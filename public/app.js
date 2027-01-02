// --- Storefront State ---
const state = {
  products: [],
  categories: [],
  currentCategory: 'all',
  currentBrand: 'all',
  brands: [],
  currentPage: 1,
  limit: 24,
  searchQuery: '',
  sort: 'default',
  minPrice: '',
  maxPrice: '',
  flashSaleOnly: false,
  vatOnly: false,
  homeSeed: Math.floor(Math.random() * 1e9) + 1,
  cart: [],
  activeOrder: null,
  countdownInterval: null,
  activeDetailProduct: null,
  selectedGalleryIndex: 0
};

// Mọi sản phẩm đã tải (lưới, tìm kiếm, chi tiết) – để thêm giỏ được cả khi SP không nằm trong trang hiện tại
const productCache = new Map();
const CART_KEY = 'hm_cart_v1';

// Socket.io (~40KB nén) tải SAU khi trang hiện xong → không làm chậm danh sách / khung chi tiết SP.
// Trước khi tải xong: các lệnh on / emit được giữ lại rồi chạy đúng thứ tự.
const socket = (() => {
  const queue = [];
  let real = null;
  const shim = {
    on(ev, fn) { if (real) real.on(ev, fn); else queue.push(['on', ev, fn]); return shim; },
    emit(...args) { if (real) real.emit(...args); else queue.push(['emit', ...args]); return shim; }
  };
  const connect = () => {
    if (real || typeof io !== 'function') return;
    real = io();
    for (const [method, ...args] of queue.splice(0)) real[method](...args);
  };
  if (typeof io === 'function') connect();
  else {
    const load = () => {
      const s = document.createElement('script');
      s.src = '/socket.io/socket.io.js';
      s.onload = connect;
      document.head.appendChild(s);
    };
    if (document.readyState === 'complete') setTimeout(load, 0);
    else window.addEventListener('load', () => setTimeout(load, 0), { once: true });
  }
  return shim;
})();

// --- DOM Elements ---
const categoriesContainer = document.getElementById('categoriesContainer');
const productGrid = document.getElementById('productGrid');
const pagination = document.getElementById('pagination');
const catalogTitle = document.getElementById('catalogTitle');
const catalogCount = document.getElementById('catalogCount');
const heroTotalProd = document.getElementById('heroTotalProd');
const btnLoadMore = document.getElementById('btnLoadMore');
const searchInput = document.getElementById('searchInput');
const searchBtn = document.getElementById('searchBtn');
const searchClearBtn = document.getElementById('searchClearBtn');
const searchDropdown = document.getElementById('searchDropdown');
const sortSelect = document.getElementById('sortSelect');
const pricePills = document.querySelectorAll('.price-pill:not([data-vat])');
const vatFilterPill = document.getElementById('vatFilterPill');
const shareFilterBtn = document.getElementById('shareFilterBtn');

// Cart & Drawer DOM
const openCartBtn = document.getElementById('openCartBtn');
const closeCartBtn = document.getElementById('closeCartBtn');
const cartDrawer = document.getElementById('cartDrawer');
const cartBackdrop = document.getElementById('cartBackdrop');
const cartItemsContainer = document.getElementById('cartItemsContainer');
const cartCount = document.getElementById('cartCount');
const drawerCount = document.getElementById('drawerCount');
const headerCartTotal = document.getElementById('headerCartTotal');
const drawerTotalAmount = document.getElementById('drawerTotalAmount');
const checkoutBtn = document.getElementById('checkoutBtn');

// Product Detail Modal DOM
const productDetailModal = document.getElementById('productDetailModal');
const closeDetailModalBtn = document.getElementById('closeDetailModalBtn');
const detailModalBody = document.getElementById('detailModalBody');

// Checkout Modal DOM
const checkoutModal = document.getElementById('checkoutModal');
const closeCheckoutBtn = document.getElementById('closeCheckoutBtn');
const cancelCheckoutBtn = document.getElementById('cancelCheckoutBtn');
const checkoutForm = document.getElementById('checkoutForm');
const summaryCount = document.getElementById('summaryCount');
const summaryTotal = document.getElementById('summaryTotal');

// VietQR Realtime Modal DOM
const qrModal = document.getElementById('qrModal');
const qrStageConnecting = document.getElementById('qrStageConnecting');
const qrStageReady = document.getElementById('qrStageReady');
const qrStageSuccess = document.getElementById('qrStageSuccess');
const closeQrModalBtn = document.getElementById('closeQrModalBtn');
const reportPaidBtn = document.getElementById('simulatePaidBtn');
const finishOrderBtn = document.getElementById('finishOrderBtn');

// --- Helper Functions ---
function formatPrice(number) {
  return (number || 0).toLocaleString('vi-VN') + ' đ';
}

function formatCompactVnd(amount) {
  const n = Math.max(0, Math.round(Number(amount) || 0));
  if (n >= 1000000) return (n / 1000000).toLocaleString('vi-VN', { maximumFractionDigits: 2 }) + 'TR';
  if (n >= 1000) return Math.round(n / 1000).toLocaleString('vi-VN') + 'K';
  return n.toLocaleString('vi-VN') + 'đ';
}

/** Luôn escape dữ liệu sản phẩm trước khi chèn vào HTML */
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function showToast(message) {
  const toast = document.getElementById('toastNotification');
  toast.innerHTML = `<i class="fa-solid fa-circle-check"></i> ${message}`;
  toast.classList.remove('hidden');
  setTimeout(() => toast.classList.add('hidden'), 2500);
}

function copyText(elementId) {
  const el = document.getElementById(elementId);
  if (!el) return;
  const text = el.value !== undefined ? el.value : el.innerText;
  navigator.clipboard.writeText(text).then(() => {
    showToast(`Đã sao chép: <strong>${esc(text)}</strong>`);
  }).catch(() => {
    uiPrompt('Sao chép thủ công:', { value: text, readOnly: true });
  });
}

function rememberProducts(list) {
  for (const p of list || []) productCache.set(p.id, { ...(productCache.get(p.id) || {}), ...p });
}

// --- API Calls ---
async function fetchCategories() {
  try {
    const res = await fetch('/api/categories');
    const json = await res.json();
    if (json.success && json.data) {
      state.categories = json.data;
      renderCategories();
    }
  } catch (err) {
    console.error('Lỗi tải danh mục:', err);
  }
}

async function fetchProducts(append = false) {
  if (append && state.loadingMore) return;
  const reqId = (state.fetchSeq = (state.fetchSeq || 0) + 1);
  if (append) state.loadingMore = true;
  window.dispatchEvent(new Event('storefront:loading'));
  if (!append) {
    catalogCount.innerText = 'Đang tải danh mục sản phẩm...';
  }
  try {
    const params = new URLSearchParams({
      page: state.currentPage,
      limit: state.limit,
      category: state.currentCategory,
      search: state.searchQuery,
      brand: state.currentBrand !== 'all' ? state.currentBrand : '',
      sort: state.sort,
      minPrice: state.minPrice,
      maxPrice: state.maxPrice
    });

    if (state.flashSaleOnly) params.set('flashSale', '1');
    if (state.vatOnly) params.set('vat', '1');
    const isDefaultHomeQuery = state.currentCategory === 'all' &&
      !state.searchQuery &&
      state.currentBrand === 'all' &&
      !state.minPrice &&
      !state.maxPrice &&
      !state.flashSaleOnly &&
      !state.vatOnly &&
      state.sort === 'default';
    if (isDefaultHomeQuery && state.homeSeed) params.set('seed', state.homeSeed);
    const res = await fetch(`/api/products?${params.toString()}`);
    const json = await res.json();

    if (reqId !== state.fetchSeq) return; // đã đổi danh mục / bộ lọc trong lúc chờ → bỏ kết quả cũ
    if (json.success) {
      rememberProducts(json.data);
      const prevLen = append ? state.products.length : 0;
      state.products = append ? [...state.products, ...json.data] : json.data;
      state.totalProducts = json.total;
      state.totalPages = json.totalPages;
      renderProducts(append ? prevLen : null);
      window.dispatchEvent(new CustomEvent('storefront:products', { detail: { products: state.products } }));
      renderPagination(json.page, json.totalPages);
      catalogCount.innerText = `Đang hiển thị ${state.products.length} / tổng ${json.total.toLocaleString('vi-VN')} SP`;
      if (heroTotalProd && state.currentCategory === 'all' && !state.searchQuery && !state.minPrice && !state.maxPrice && !state.flashSaleOnly && !state.vatOnly) {
        heroTotalProd.innerText = json.total.toLocaleString('vi-VN');
      }

      if (btnLoadMore) {
        if (json.page >= json.totalPages) {
          btnLoadMore.style.display = 'none';
        } else {
          btnLoadMore.style.display = 'inline-flex';
          btnLoadMore.innerHTML = `<i class="fa-solid fa-angles-down"></i> Tải Thêm Sản Phẩm (còn ${json.total - state.products.length} SP)`;
        }
      }
    }
  } catch (err) {
    console.error('Lỗi tải sản phẩm:', err);
    catalogCount.innerText = 'Lỗi kết nối! Vui lòng thử lại.';
    window.dispatchEvent(new Event('storefront:error'));
  } finally {
    if (append) state.loadingMore = false;
  }
}

if (btnLoadMore) {
  btnLoadMore.addEventListener('click', () => {
    if (state.loadingMore) return; // đang tải trang trước → không nhảy cóc trang
    btnLoadMore.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Đang tải thêm sản phẩm...';
    state.currentPage++;
    fetchProducts(true);
  });
}

function triggerHomeShuffle(scrollToCatalog = false) {
  state.homeSeed = Math.floor(Math.random() * 1e9) + 1;
  state.currentPage = 1;
  fetchProducts(false);
  window.dispatchEvent(new Event('storefront:refresh-featured'));
  if (scrollToCatalog) document.getElementById('catalog')?.scrollIntoView({ behavior: 'smooth' });
}

const refreshHomeBtn = document.getElementById('refreshHomeBtn');
if (refreshHomeBtn) refreshHomeBtn.addEventListener('click', () => triggerHomeShuffle(false));

const funnelShuffleBtn = document.getElementById('funnelShuffleBtn');
if (funnelShuffleBtn) funnelShuffleBtn.addEventListener('click', () => triggerHomeShuffle(true));

// --- Recently Viewed (real browser history only) ---
const RECENT_KEY = 'hm_recent_v1';
function loadRecentViewed() {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(list) ? list.filter(i => i && Number.isInteger(Number(i.id)) && Number(i.price) > 0) : [];
  } catch (e) {
    return [];
  }
}

function recordRecentlyViewed(prod) {
  const id = Number(prod?.id);
  const price = Number(prod?.price);
  if (!Number.isInteger(id) || id <= 0 || !(price > 0) || prod.in_stock === false) return;
  const entry = {
    id,
    name: String(prod.name || '').slice(0, 120),
    price,
    original_price: Number(prod.original_price) || 0,
    discount_percent: Number(prod.discount_percent) || 0,
    image: String(prod.image || ''),
    variant_count: Number(prod.variant_count) || (Array.isArray(prod.variants) ? prod.variants.length : 1),
    in_stock: true
  };
  const next = [entry, ...loadRecentViewed().filter(i => i.id !== id)].slice(0, 8);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch (e) {}
  renderRecentViewed();
}

function renderRecentViewed() {
  const bar = document.getElementById('recentViewedBar');
  const track = document.getElementById('recentViewedTrack');
  if (!bar || !track) return;
  const items = loadRecentViewed();
  if (!items.length) { bar.hidden = true; track.innerHTML = ''; return; }
  for (const item of items) {
    if (!productCache.has(item.id)) productCache.set(item.id, item);
  }
  bar.hidden = false;
  track.innerHTML = items.map(item => {
    const save = item.original_price > item.price ? item.original_price - item.price : 0;
    return `
      <div class="rv-card">
        <button type="button" class="rv-card-main" onclick="openProductDetail(${Number(item.id)})">
          <img src="${esc(item.image)}" alt="${esc(item.name)}" loading="lazy" decoding="async">
          <div class="rv-info">
            <span class="rv-name">${esc(item.name)}</span>
            <div class="rv-price-row">
              <strong>${formatPrice(item.price)}</strong>
              ${save >= 1000 ? `<span class="rv-off">-${Math.round((save / item.original_price) * 100)}%</span>` : ''}
            </div>
          </div>
        </button>
        <div class="rv-actions">
          <button type="button" class="rv-buy" onclick="buyNowInstant(${Number(item.id)})">Mua ngay</button>
          <button type="button" class="rv-cart" aria-label="Thêm vào giỏ" onclick="addToCart(${Number(item.id)})"><i class="fa-solid fa-cart-plus"></i></button>
        </div>
      </div>`;
  }).join('');
}

document.getElementById('clearRecentViewedBtn')?.addEventListener('click', () => {
  try { localStorage.removeItem(RECENT_KEY); } catch (e) {}
  renderRecentViewed();
});

// --- Shopee-Style Customer Interest Tracking & Personalized Recommendations ---
const INTEREST_KEY = 'hm_interest_v1';
const TOPIC_RULES = [
  { key: 'sac du phong', label: 'Sạc dự phòng', query: 'sac du phong', re: /(?:pin|sac)\s*du\s*phong|power\s*bank/ },
  { key: 'cap sac', label: 'Cáp sạc', query: 'cap sac', re: /(?:day\s*)?cap\s*sac|day\s*sac|cap\s*(?:type\s*c|lightning|usb)/ },
  { key: 'cu sac', label: 'Củ sạc nhanh', query: 'cu sac', re: /(?:cu|coc|bo)\s*sac|adapter\s*sac/ },
  { key: 'tai nghe', label: 'Tai nghe', query: 'tai nghe', re: /tai\s*nghe|earphone|airpods|tws/ },
  { key: 'loa bluetooth', label: 'Loa Bluetooth', query: 'loa bluetooth', re: /loa\s*(?:bluetooth|khong\s*day|mini|nghe\s*nhac)/ },
  { key: 'op lung', label: 'Ốp lưng', query: 'op lung', re: /op\s*lung|bao\s*da\s*dien\s*thoai/ },
  { key: 'cuong luc', label: 'Kính cường lực', query: 'cuong luc', re: /kinh\s*cuong\s*luc|dan\s*man\s*hinh/ },
  { key: 'gia do dien thoai', label: 'Giá đỡ điện thoại', query: 'gia do', re: /gia\s*do\s*(?:dien\s*thoai|ipad|laptop)|kep\s*dien\s*thoai/ },
  { key: 'gay chup anh', label: 'Gậy chụp ảnh / Tripod', query: 'tripod', re: /gay\s*(?:chup\s*anh|selfie)|chan\s*may|tripod/ },
  { key: 'micro thu am', label: 'Micro thu âm', query: 'micro', re: /micro\s*(?:thu\s*am|khong\s*day|cai\s*ao|livestream)?/ },
  { key: 'den livestream', label: 'Đèn quay / Livestream', query: 'den', re: /den\s*(?:livestream|tro\s*sang|ban|hoc|ngu|led)/ },
  { key: 'dong ho thong minh', label: 'Đồng hồ thông minh', query: 'dong ho', re: /dong\s*ho\s*(?:thong\s*minh|smartwatch)|day\s*dong\s*ho/ },
  { key: 'ban phim', label: 'Bàn phím', query: 'ban phim', re: /ban\s*phim/ },
  { key: 'chuot may tinh', label: 'Chuột máy tính', query: 'chuot', re: /chuot\s*(?:khong\s*day|may\s*tinh|gaming|bluetooth)/ },
  { key: 'hub chuyen doi', label: 'Hub / Đầu chuyển', query: 'hub', re: /hub\s*(?:type\s*c|usb|chuyen)|dau\s*chuyen|otg/ },
  { key: 'the nho usb', label: 'Thẻ nhớ / USB', query: 'usb', re: /the\s*nho|\busb\b|o\s*cung/ },
  { key: 'quat mini', label: 'Quạt mini / Tích điện', query: 'quat', re: /quat\s*(?:mini|tich\s*dien|cam\s*tay|de\s*ban)/ },
  { key: 'may hut bui', label: 'Máy hút bụi', query: 'hut bui', re: /may\s*hut\s*bui|robot\s*hut\s*bui/ },
  { key: 'binh giu nhiet', label: 'Bình giữ nhiệt', query: 'binh giu nhiet', re: /binh\s*giu\s*nhiet|ly\s*giu\s*nhiet/ },
  { key: 'noi chien', label: 'Nồi chiên / Gia dụng bếp', query: 'noi', re: /noi\s*(?:chien|com|lau)|am\s*sieu\s*toc|bep\s*(?:tu|dien)|may\s*xay/ },
  { key: 'may say toc', label: 'Máy sấy / Làm đẹp', query: 'may say', re: /may\s*say\s*toc|may\s*uon|ban\s*la|ban\s*ui/ },
  { key: 'tong do cao rau', label: 'Tông đơ / Cạo râu', query: 'cao rau', re: /tong\s*do|may\s*cao\s*rau/ },
  { key: 'tui chong soc', label: 'Túi chống sốc / Balo', query: 'tui', re: /tui\s*(?:chong\s*soc|deo|dung)|balo/ },
  { key: 'camera', label: 'Camera / Webcam', query: 'camera', re: /camera|webcam/ },
  { key: 'o cam dien', label: 'Ổ cắm điện', query: 'o cam', re: /o\s*cam\s*(?:dien|thong\s*minh|usb)?/ },
  { key: 'can dien tu', label: 'Cân điện tử', query: 'can dien tu', re: /can\s*(?:dien\s*tu|suc\s*khoe|tieu\s*ly)/ }
];

const BesiTracker = (() => {
  const flat = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim();
  const HALF_LIFE_MS = 7 * 86400 * 1000;

  function readStore() {
    try {
      const raw = JSON.parse(localStorage.getItem(INTEREST_KEY) || '{}');
      return raw && typeof raw.topics === 'object' && raw.topics ? raw : { topics: {} };
    } catch (e) {
      return { topics: {} };
    }
  }

  function writeStore(data) {
    try { localStorage.setItem(INTEREST_KEY, JSON.stringify(data)); } catch (e) {}
  }

  function decayedScore(entry, now = Date.now()) {
    const age = Math.max(0, now - (Number(entry.lastAt) || now));
    return (Number(entry.score) || 0) * Math.pow(0.5, age / HALF_LIFE_MS);
  }

  function extractProductTopic(prod) {
    if (!prod || !prod.name) return null;
    const norm = flat(prod.name);
    for (const rule of TOPIC_RULES) {
      if (rule.re.test(norm)) {
        return { key: rule.key, label: rule.label, query: rule.query, categoryId: prod.category_id || null };
      }
    }
    const catObj = (typeof state !== 'undefined' && Array.isArray(state.categories) && prod.category_id)
      ? state.categories.find(c => Number(c.id) === Number(prod.category_id))
      : null;
    if (catObj && catObj.name) {
      const q = flat(catObj.name);
      return { key: `cat:${catObj.id}`, label: catObj.name, query: q, categoryId: Number(catObj.id) };
    }
    const headWords = norm.split(' ').filter(w => w.length >= 2).slice(0, 2).join(' ');
    if (headWords.length >= 4) {
      return { key: headWords, label: headWords.replace(/\b\w/g, c => c.toUpperCase()), query: headWords, categoryId: prod.category_id || null };
    }
    return null;
  }

  function recordSignal({ key, label, query, categoryId = null, weight = 3 }) {
    const k = String(key || '').trim();
    const lbl = String(label || '').trim();
    const q = String(query || '').trim();
    if (!k || (!q && !categoryId)) return;
    const now = Date.now();
    const store = readStore();
    const prev = store.topics[k];
    const baseScore = prev ? decayedScore(prev, now) : 0;
    store.topics[k] = {
      key: k,
      label: lbl || prev?.label || q,
      query: q || prev?.query || '',
      categoryId: categoryId || prev?.categoryId || null,
      score: Math.round((baseScore + weight) * 100) / 100,
      hits: (prev?.hits || 0) + 1,
      lastAt: now
    };
    const topEntries = Object.entries(store.topics)
      .sort((a, b) => decayedScore(b[1], now) - decayedScore(a[1], now))
      .slice(0, 8);
    store.topics = Object.fromEntries(topEntries);
    store.updatedAt = now;
    writeStore(store);
    window.dispatchEvent(new CustomEvent('storefront:interest-updated', { detail: { activeKey: k } }));
  }

  function trackProduct(prod, weight = 3) {
    const topic = extractProductTopic(prod);
    if (topic) recordSignal({ ...topic, weight });
  }

  function trackSearch(rawQuery) {
    const clean = String(rawQuery || '').trim();
    const norm = flat(clean);
    if (norm.length < 2) return;
    const hitRule = TOPIC_RULES.find(r => r.re.test(norm));
    if (hitRule) {
      recordSignal({ key: hitRule.key, label: hitRule.label, query: hitRule.query, weight: 5 });
    } else {
      recordSignal({ key: `q:${norm}`, label: clean.slice(0, 32), query: norm, weight: 5 });
    }
  }

  function trackCategory(catId, catName) {
    const id = Number(catId);
    if (!Number.isInteger(id) || id <= 0) return;
    const name = String(catName || '').trim();
    recordSignal({ key: `cat:${id}`, label: name || `Danh mục #${id}`, query: '', categoryId: id, weight: 3 });
  }

  function getTopics(limit = 5) {
    const now = Date.now();
    const store = readStore();
    return Object.values(store.topics)
      .map(t => ({ ...t, currentScore: decayedScore(t, now) }))
      .filter(t => t.currentScore >= 0.5)
      .sort((a, b) => b.currentScore - a.currentScore)
      .slice(0, limit);
  }

  function getTopInterest() {
    return getTopics(1)[0] || null;
  }

  function clear() {
    try { localStorage.removeItem(INTEREST_KEY); } catch (e) {}
    window.dispatchEvent(new CustomEvent('storefront:interest-updated', { detail: { activeKey: '' } }));
  }

  return { extractProductTopic, trackProduct, trackSearch, trackCategory, getTopics, getTopInterest, clear };
})();
window.BesiTracker = BesiTracker;

let activeForYouKey = '';
let forYouFetchSeq = 0;

function syncFunnelForYouShortcut() {
  const wrap = document.querySelector('#besiFunnelStrip .bfs-actions');
  if (!wrap) return;
  let btn = document.getElementById('funnelForYouBtn');
  const top = BesiTracker.getTopInterest();
  if (!top) {
    if (btn) btn.remove();
    return;
  }
  if (!btn) {
    btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'funnelForYouBtn';
    btn.className = 'bfs-pill is-foryou';
    wrap.prepend(btn);
  }
  btn.innerHTML = `<i class="fa-solid fa-bullseye"></i> Riêng bạn: ${esc(top.label)}`;
  btn.onclick = () => applyInterestToMainGrid(top);
}

function applyInterestToMainGrid(topic) {
  if (!topic) return;
  if (topic.query) {
    if (typeof searchInput !== 'undefined' && searchInput) searchInput.value = topic.label;
    state.searchQuery = topic.query;
    state.currentCategory = 'all';
    state.currentBrand = 'all';
    state.flashSaleOnly = false;
    state.vatOnly = false;
    if (vatFilterPill) { vatFilterPill.classList.remove('active'); vatFilterPill.setAttribute('aria-pressed', 'false'); }
    state.currentPage = 1;
    if (typeof catalogTitle !== 'undefined' && catalogTitle) {
      catalogTitle.innerText = `🎯 Gợi ý chuẩn gu: Chỉ toàn "${topic.label}"`;
    }
    if (typeof syncFilterUrl === 'function') syncFilterUrl({ push: true });
    fetchProducts();
  } else if (topic.categoryId) {
    state.currentCategory = String(topic.categoryId);
    state.searchQuery = '';
    if (typeof searchInput !== 'undefined' && searchInput) searchInput.value = '';
    state.currentPage = 1;
    if (typeof catalogTitle !== 'undefined' && catalogTitle) catalogTitle.innerText = topic.label;
    renderCategories();
    if (typeof syncFilterUrl === 'function') syncFilterUrl({ push: true });
    fetchProducts();
  }
  document.getElementById('productGrid')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function renderForYouSection(preferredKey = '') {
  syncFunnelForYouShortcut();
  const sec = document.getElementById('besiForYouSection');
  const grid = document.getElementById('besiForYouGrid');
  const topicsEl = document.getElementById('besiForYouTopics');
  const titleEl = document.getElementById('besiForYouTitle');
  const allBtn = document.getElementById('besiForYouSeeAllBtn');
  if (!sec || !grid) return;

  const topics = BesiTracker.getTopics(5);
  if (!topics.length) {
    activeForYouKey = '';
    sec.hidden = true;
    grid.innerHTML = '';
    return;
  }

  const chosen = topics.find(t => t.key === (preferredKey || activeForYouKey)) || topics[0];
  activeForYouKey = chosen.key;

  if (topicsEl) {
    topicsEl.innerHTML = topics.map(t =>
      `<button type="button" class="bfy-topic-pill ${t.key === chosen.key ? 'active' : ''}" data-fy-key="${esc(t.key)}">${esc(t.label)}</button>`
    ).join('');
    topicsEl.querySelectorAll('.bfy-topic-pill').forEach(btn => {
      btn.addEventListener('click', () => renderForYouSection(btn.dataset.fyKey || ''));
    });
  }
  if (titleEl) {
    titleEl.innerText = `Vì bạn quan tâm "${chosen.label}" — Chỉ gợi ý toàn ${chosen.label}`;
  }
  if (allBtn) {
    allBtn.innerHTML = `Xem tất cả ${esc(chosen.label)} <i class="fa-solid fa-arrow-right"></i>`;
    allBtn.onclick = () => applyInterestToMainGrid(chosen);
  }

  const seq = ++forYouFetchSeq;
  try {
    let list = [];
    if (chosen.query) {
      const r1 = await (await fetch(`/api/products?inStock=1&limit=12&search=${encodeURIComponent(chosen.query)}`)).json();
      if (seq !== forYouFetchSeq) return;
      if (r1.success && Array.isArray(r1.data)) list = r1.data;
    }
    if (!list.length && chosen.categoryId) {
      const r2 = await (await fetch(`/api/products?inStock=1&limit=12&category=${encodeURIComponent(chosen.categoryId)}`)).json();
      if (seq !== forYouFetchSeq) return;
      if (r2.success && Array.isArray(r2.data)) list = r2.data;
    }
    if (!list.length) {
      sec.hidden = true;
      grid.innerHTML = '';
      return;
    }
    rememberProducts(list);
    grid.innerHTML = list.slice(0, 8).map(productCardHtml).join('');
    sec.hidden = false;
    window.dispatchEvent(new CustomEvent('storefront:flash-sale-rendered'));
  } catch (e) {}
}

document.getElementById('besiForYouResetBtn')?.addEventListener('click', () => {
  BesiTracker.clear();
  renderForYouSection('');
  showToast('Đã đặt lại gợi ý theo sở thích.');
});

window.addEventListener('storefront:interest-updated', e => {
  renderForYouSection(e.detail?.activeKey || '');
});

// --- Brand Filters ---
async function loadBrands() {
  const container = document.getElementById('brandPills');
  if (!container) return;
  try {
    const res = await fetch('/api/brands');
    const json = await res.json();
    if (json.success && Array.isArray(json.data) && json.data.length) {
      state.brands = json.data;
      renderBrandPills();
    }
  } catch (err) {
    console.error('Lỗi tải danh mục thương hiệu:', err);
  }
}

function renderBrandPills() {
  const container = document.getElementById('brandPills');
  if (!container) return;
  const list = state.brands || [];
  if (state.currentBrand !== 'all') {
    const hit = list.find(b => slugifyQuery(b.name) === slugifyQuery(state.currentBrand));
    if (hit) state.currentBrand = hit.name;
  }
  let html = `<button type="button" class="brand-pill ${state.currentBrand === 'all' ? 'active' : ''}" data-brand="all"><i class="fa-solid fa-border-all"></i> Tất cả</button>`;
  for (const b of list) {
    const isAct = state.currentBrand.toLowerCase() === b.name.toLowerCase();
    const displayName = b.name.toLowerCase() === 'ulanzi' ? 'Ulanzi' : b.name;
    html += `<button type="button" class="brand-pill ${isAct ? 'active' : ''}" data-brand="${esc(displayName)}" title="${esc(displayName)} (${b.count} SP)"><i class="fa-solid fa-gem"></i> ${esc(displayName)} <span class="brand-pill-count">${b.count}</span></button>`;
  }
  container.innerHTML = html;
  container.querySelectorAll('.brand-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      const b = btn.getAttribute('data-brand');
      container.querySelectorAll('.brand-pill').forEach(x => x.classList.remove('active'));
      btn.classList.add('active');
      state.currentBrand = b;
      state.currentPage = 1;
      state.searchQuery = '';
      if (typeof searchInput !== 'undefined' && searchInput) searchInput.value = '';
      if (b === 'all') {
        catalogTitle.innerText = state.currentCategory === 'all' ? 'Bảng Giá Sỉ Toàn Kho' : catalogTitle.innerText;
      } else {
        catalogTitle.innerText = `Thương hiệu ${b} chính hãng`;
      }
      if (typeof syncFilterUrl === 'function') syncFilterUrl({ push: true });
      fetchProducts();
    });
  });
}

// --- Render Categories ---
// Icon theo tên danh mục (trước đây gán theo thứ tự nên "Máy tính bảng" ra icon ô tô, "Đồng hồ" ra tay cầm game)
const CATEGORY_ICONS = [
  [/điện thoại/i, 'fa-mobile-screen'], [/gia dụng|điện máy/i, 'fa-plug'], [/âm thanh|loa|tai nghe/i, 'fa-headphones'],
  [/nhà cửa|đời sống/i, 'fa-house'], [/ô tô|xe máy|xe đạp/i, 'fa-car'], [/máy tính|laptop/i, 'fa-laptop'],
  [/thời trang|quần áo/i, 'fa-shirt'], [/camping|phượt|cắm trại/i, 'fa-campground'], [/người lớn|phòng the/i, 'fa-heart'],
  [/dịch vụ|phần mềm/i, 'fa-cloud'], [/văn phòng/i, 'fa-pen-ruler'], [/mẹ và bé|mẹ & bé/i, 'fa-baby'],
  [/phong thuỷ|phong thủy|tâm linh/i, 'fa-yin-yang'], [/mạng/i, 'fa-wifi'], [/đồng hồ/i, 'fa-clock'],
  [/sức khỏe|sức khoẻ|làm đẹp/i, 'fa-heart-pulse'], [/đồ chơi/i, 'fa-puzzle-piece'], [/thú cưng/i, 'fa-paw']
];
function categoryIcon(name) {
  const hit = CATEGORY_ICONS.find(([re]) => re.test(name));
  return hit ? hit[1] : 'fa-tag';
}

function renderCategories() {
  let html = `<button class="cat-btn ${state.currentCategory === 'all' ? 'active' : ''}" data-id="all">
    <i class="fa-solid fa-border-all"></i> Tất Cả Sản Phẩm
  </button>`;

  // Chỉ hiện danh mục gốc còn sản phẩm (lọc danh mục cha đã bao gồm danh mục con ở server).
  // Danh mục nhạy cảm (người lớn) xếp cuối, không đứng giữa trang chủ.
  const sensitive = c => /người lớn|phòng the/i.test(c.name);
  const roots = state.categories
    .filter(c => !c.parent_id && (c.product_count ?? 1) > 0)
    .sort((a, b) => (sensitive(a) - sensitive(b)) || (b.product_count || 0) - (a.product_count || 0));

  roots.forEach(cat => {
    html += `<button class="cat-btn${sensitive(cat) ? ' cat-sensitive' : ''} ${state.currentCategory == cat.id ? 'active' : ''}" data-id="${cat.id}" title="${esc(cat.name)} (${cat.product_count || 0} SP)">
      <i class="fa-solid ${categoryIcon(cat.name)}"></i> <span class="cat-btn-name">${esc(cat.name)}</span><i class="fa-solid fa-chevron-right cat-btn-arrow" aria-hidden="true"></i>
    </button>`;
  });

  categoriesContainer.innerHTML = html + `<button type="button" class="cat-more" data-store-action="categories"><i class="fa-solid fa-ellipsis"></i> Xem thêm</button>`;

  categoriesContainer.querySelectorAll('.cat-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      categoriesContainer.querySelectorAll('.cat-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.currentCategory = btn.getAttribute('data-id');
      state.currentPage = 1;

      const catObj = state.categories.find(c => c.id == state.currentCategory);
      catalogTitle.innerText = catObj ? catObj.name : (state.flashSaleOnly ? '⚡ Đang Flash Sale Giá Sỉ' : 'Bảng Giá Sỉ Toàn Kho');
      if (catObj) BesiTracker.trackCategory(catObj.id, catObj.name);
      fetchProducts();
    });
  });
}

// --- Render Products ---
// Nhãn góc ảnh (1 nhãn, như mẫu): Hết hàng > Giảm sâu > Mall. % giảm hiện cạnh giá gốc.
function productStockBadge(p) {
  if (p.in_stock === false) {
    return `<span class="stock-pill is-out" title="Sản phẩm tạm hết hàng"><i class="fa-solid fa-circle-xmark"></i> Hết hàng</span>`;
  }
  const qty = p.stock != null ? p.stock : (p.stock_qty != null ? p.stock_qty : null);
  if (qty != null && Number(qty) > 0) {
    return `<span class="stock-pill is-in" title="Sẵn kho hàng, sẵn sàng giao toàn quốc"><i class="fa-solid fa-boxes-stacked"></i> Sẵn kho: <b>${qty} sp</b></span>`;
  }
  return `<span class="stock-pill is-in" title="Hàng sẵn tại kho, sẵn sàng giao toàn quốc"><i class="fa-solid fa-boxes-stacked"></i> Sẵn kho: <b>Còn hàng</b></span>`;
}
/** Dòng chữ nhỏ trên thẻ SP: "BH 6 tháng · Còn 7" (đủ chỗ trên điện thoại, không bị cắt) */
function shortWarranty(w) {
  const t = String(w || '').trim();
  if (!t || /^không/i.test(t)) return 'Đồng kiểm';
  return t.replace(/^bảo hành\s*/i, 'BH ').replace(/chính hãng/i, 'chính hãng').slice(0, 22);
}
function cardStockText(p) {
  if (p.in_stock === false) return '<span class="card-stock is-out">Hết hàng</span>';
  const qty = p.stock != null ? p.stock : (p.stock_qty != null ? p.stock_qty : null);
  return `<span class="card-stock">${qty != null && Number(qty) > 0 ? `Còn <b>${Number(qty).toLocaleString('vi-VN')}</b>` : '<b>Còn hàng</b>'}</span>`;
}
/** Khách sỉ đã duyệt (đăng nhập) – máy chủ đã trả đúng giá; chỉ để chữ trên thẻ nói đúng loại giá. */
const isWholesaleView = () => document.body.dataset.tier === 'wholesale';
window.addEventListener('storefront:tier', () => { if (state.products.length) renderProducts(); });

function productBadges(p) {
  if (p.in_stock === false) return `<span class="card-tag tag-out">Hết hàng</span>`;
  if (p.is_mall && p.is_flash_sale) {
    return `<div class="card-tag-group"><span class="card-tag tag-mall"><i class="fa-solid fa-crown"></i> Shop Mall</span><span class="card-tag tag-flash"><i class="fa-solid fa-bolt"></i> FLASH SALE</span></div>`;
  }
  if (p.is_flash_sale) return `<span class="card-tag tag-flash"><i class="fa-solid fa-bolt"></i> FLASH SALE</span>`;
  if (p.is_mall) return `<span class="card-tag tag-mall"><i class="fa-solid fa-crown"></i> Shop Mall</span>`;
  return isWholesaleView() ? `<span class="card-tag tag-si"><i class="fa-solid fa-tag"></i> GIÁ SỈ KHO</span>` : '';
}

function renderProducts(appendFrom = null) {
  if (state.products.length === 0) {
    productGrid.innerHTML = `
      <div style="grid-column: 1/-1; text-align: center; padding: 60px 20px; color: #64748b;">
        <i class="fa-solid fa-box-open" style="font-size: 54px; color: #cbd5e1; margin-bottom: 14px;"></i>
        <h3 style="color: #2f3747; margin-bottom: 6px;">Không tìm thấy sản phẩm nào</h3>
        <p>Vui lòng thử tìm kiếm với từ khóa khác hoặc bỏ chọn bộ lọc giá.</p>
      </div>`;
    return;
  }

  // Tải thêm (cuộn vô hạn): chỉ chèn thẻ mới, không vẽ lại các thẻ đã có để tránh giật scroll
  if (appendFrom != null && appendFrom > 0 && appendFrom < state.products.length && productGrid.children.length > 0) {
    productGrid.insertAdjacentHTML('beforeend', state.products.slice(appendFrom).map(productCardHtml).join(''));
    return;
  }
  productGrid.innerHTML = state.products.map(productCardHtml).join('');
}

function formatShopeeSold(n) {
  const qty = Math.floor(Number(n) || 0);
  if (qty <= 0) return '';
  if (qty < 1000) return `Đã bán ${qty}`;
  const k = Math.floor(qty / 100) / 10;
  return `Đã bán ${String(k).replace('.', ',').replace(/,0$/, '')}k`;
}

// Chỉ số THẬT từ máy chủ (đánh giá đã duyệt, lượt bán thật) – không tự sinh khi thiếu
function socialProofOf(p) {
  const sold = Math.max(0, Math.floor(Number(p && p.sold_count) || 0));
  const count = Math.max(0, Math.floor(Number(p && p.rating_count) || 0));
  const avg = count > 0 ? Number(p.rating_avg) || 0 : 0;
  return { sold, avg, avgText: avg ? avg.toFixed(1).replace('.', ',') : '', count };
}
function socialProofHtml(sp) {
  if (!sp.count && !sp.sold) return '';
  return `<div class="card-shopee-social">${sp.count ? `<span class="shopee-rating-pill" title="${sp.count} đánh giá"><i class="fa-solid fa-star"></i> <b>${esc(sp.avgText)}</b></span>` : ''}${sp.sold ? `<span class="shopee-sold-text"><i class="fa-solid fa-fire-flame-curved"></i> ${esc(formatShopeeSold(sp.sold))}</span>` : ''}</div>`;
}

function productCardHtml(p) {
    const soldOut = p.in_stock === false;
    const sp = socialProofOf(p);
    return `
    <div class="luxury-card${soldOut ? ' is-sold-out' : (p.is_flash_sale ? ' is-flash-card' : '')}" data-id="${p.id}">
      <div class="card-media" data-shop-product="${p.id}" onclick="openProductDetail(${p.id})" style="cursor:pointer;">
        ${productBadges(p)}
        ${!soldOut && p.discount_percent >= 20 ? `<span class="card-corner-off"><b>-${p.discount_percent}%</b><small>GIẢM</small></span>` : ''}
        <button type="button" class="card-heart" data-favorite-id="${p.id}" aria-label="Lưu sản phẩm" aria-pressed="false"><i class="fa-regular fa-heart"></i></button>
        <img src="${esc(p.image)}" alt="${esc(p.name)}" width="400" height="400" loading="lazy" decoding="async" onerror="this.onerror=null; this.src='data:image/svg+xml;utf8,<svg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'400\\' height=\\'400\\' viewBox=\\'0 0 400 400\\'><rect fill=\\'%23111422\\' width=\\'400\\' height=\\'400\\'/><text fill=\\'%238b92b3\\' font-size=\\'18\\' font-family=\\'sans-serif\\' x=\\'50%\\' y=\\'50%\\' text-anchor=\\'middle\\'>BESI</text></svg>'">

        <div class="card-quick-overlay">
          <button class="btn-quick-view" onclick="openProductDetail(${p.id})">
            <i class="fa-solid fa-eye"></i> Xem Chi Tiết
          </button>
        </div>
      </div>

      <div class="card-details">
        ${p.brand ? `<div class="card-brand-tag"><i class="fa-solid fa-gem"></i> ${esc(p.brand.toLowerCase() === 'ulanzi' ? 'Ulanzi' : p.brand)}</div>` : ''}
        <h3 class="card-title" title="${esc(p.name)}" onclick="openProductDetail(${p.id})">${esc(p.name)}</h3>

        <div class="card-pricing">
          <span class="price-highlight">${formatPrice(p.price)}</span>
          ${p.original_price > p.price ? `<span class="price-old-row"><span class="price-strike">${formatPrice(p.original_price)}</span>${p.discount_percent > 0 ? `<span class="price-off">-${p.discount_percent}%</span>` : ''}</span>` : ''}
          ${!soldOut ? (p.original_price > p.price && (p.original_price - p.price) >= 3000 ? `<span class="si-save-chip"><i class="fa-solid fa-fire-flame-curved"></i> Rẻ hơn ${formatCompactVnd(p.original_price - p.price)}${isWholesaleView() ? ' · Giá sỉ' : ''}</span>` : (isWholesaleView() ? `<span class="si-save-chip is-base"><i class="fa-solid fa-check-double"></i> Giá sỉ của bạn</span>` : `<span class="si-save-chip is-base is-login" data-store-action="account"><i class="fa-solid fa-user-tie"></i> Khách sỉ: đăng ký xem giá sỉ</span>`)) : ''}
        </div>

        <div class="card-meta">
          <span title="${esc(p.warranty || 'Không bảo hành')}">${esc(shortWarranty(p.warranty))}</span>
          ${cardStockText(p)}
        </div>
        ${p.has_vat ? `<div class="card-vat-note"><span class="vat-pill" title="Sản phẩm hỗ trợ xuất hoá đơn GTGT (VAT)"><i class="fa-solid fa-file-invoice"></i> Có thể xuất VAT</span></div>` : ''}
        ${socialProofHtml(sp)}

        <div class="card-actions-row">
          <button class="btn-add-mini" title="Thêm vào giỏ" aria-label="Thêm vào giỏ" onclick="addToCart(${p.id})" ${soldOut ? 'disabled' : ''}>
            <i class="fa-solid fa-cart-plus"></i>
          </button>
          <button class="btn-buy-instant" onclick="buyNowInstant(${p.id})" ${soldOut ? 'disabled' : ''}>
            ${soldOut ? 'Hết hàng' : 'Mua ngay'}
          </button>
        </div>
      </div>
    </div>`;
}

// --- Pagination ---
function renderPagination(current, total) {
  if (total <= 1) {
    pagination.innerHTML = '';
    return;
  }

  let html = '';
  if (current > 1) {
    html += `<button class="pag-btn" onclick="changePage(${current - 1})"><i class="fa-solid fa-chevron-left"></i> Trước</button>`;
  }

  const maxBtns = 5;
  let start = Math.max(1, current - 2);
  let end = Math.min(total, start + maxBtns - 1);
  if (end - start < maxBtns - 1) {
    start = Math.max(1, end - maxBtns + 1);
  }

  for (let i = start; i <= end; i++) {
    html += `<button class="pag-btn ${i === current ? 'active' : ''}" onclick="changePage(${i})">${i}</button>`;
  }

  if (current < total) {
    html += `<button class="pag-btn" onclick="changePage(${current + 1})">Sau <i class="fa-solid fa-chevron-right"></i></button>`;
  }

  pagination.innerHTML = html;
}

function changePage(page) {
  state.currentPage = page;
  fetchProducts();
  window.scrollTo({ top: 380, behavior: 'smooth' });
}

// --- FULL PRODUCT DETAIL MODAL (Gallery + Video + Specs + Phân loại) ---
let detailRequestVersion = 0;
// Trang /sp/: máy chủ nhúng sẵn dữ liệu SP (không kèm mô tả) → vẽ khung chi tiết ngay, không chờ API
let ssrBootData;
function ssrBootProduct(id) {
  if (ssrBootData === undefined) {
    try { ssrBootData = JSON.parse(document.getElementById('ssrProductData')?.textContent || 'null'); } catch (e) { ssrBootData = null; }
  }
  return ssrBootData && Number(ssrBootData.id) === Number(id) ? ssrBootData : null;
}
async function openProductDetail(productId) {
  const requestVersion = ++detailRequestVersion;
  searchDropdown.classList.add('hidden');
  productDetailModal.classList.add('open');
  modalQty = 1;

  // Hiển thị tức thì (0ms) từ bộ nhớ đệm nếu sản phẩm vừa được bấm từ danh sách
  const numId = Number(productId);
  const initial = (typeof productCache !== 'undefined' && productCache.get(numId)) ||
                  (state.products && state.products.find(p => p.id === numId)) ||
                  ssrBootProduct(numId);
  if (initial) {
    state.activeDetailProduct = initial;
    setProductHash(initial);
    recordRecentlyViewed(initial);
    BesiTracker.trackProduct(initial, 3);
    state.selectedGalleryIndex = 0;
    const vs = initial.variants || [];
    const def = vs.find(v => v.is_default && v.in_stock) || vs.find(v => v.id === initial.variation_id && v.in_stock) || vs.find(v => v.in_stock) || null;
    state.selectedVariantId = vs.length === 1 ? vs[0].id : vs.length > 1 ? (def ? def.id : null) : null;
    renderDetailModal(initial);
  } else {
    detailModalBody.innerHTML = `
      <div style="text-align: center; padding: 60px;">
        <i class="fa-solid fa-spinner fa-spin" style="font-size: 40px; color: var(--gold);"></i>
        <p style="margin-top: 14px; font-weight: 700; color: #94a3b8;">Đang tải thông số kỹ thuật, phân loại & album ảnh...</p>
      </div>`;
  }

  try {
    const res = await fetch(`/api/products/${productId}`);
    const json = await res.json();
    if (requestVersion !== detailRequestVersion || !productDetailModal.classList.contains('open')) return;
    if (!json.success || !json.data) {
      if (!initial) {
        detailModalBody.innerHTML = `<p style="text-align: center; color: #ef4444;">Không thể tải chi tiết sản phẩm.</p>`;
      }
      return;
    }

    const prod = json.data;
    rememberProducts([prod]);
    recordRecentlyViewed(prod);
    BesiTracker.trackProduct(prod, 3);
    BesiPixel.track('ViewContent', { id: prod.id, name: prod.name, price: prod.price });
    state.activeDetailProduct = prod;
    setProductHash(prod);
    const vs = prod.variants || [];
    const curV = vs.find(v => String(v.id) === String(state.selectedVariantId));
    if (!curV) {
      const def = vs.find(v => v.is_default && v.in_stock) || vs.find(v => v.id === prod.variation_id && v.in_stock) || vs.find(v => v.in_stock) || null;
      state.selectedVariantId = vs.length === 1 ? vs[0].id : vs.length > 1 ? (def ? def.id : null) : null;
    }
    renderDetailModal(prod);
  } catch (err) {
    if (requestVersion !== detailRequestVersion || !productDetailModal.classList.contains('open')) return;
    if (!initial) {
      detailModalBody.innerHTML = `<p style="text-align: center; color: #ef4444;">Lỗi kết nối máy chủ.</p>`;
    }
  }
}

function selectedVariant(prod = state.activeDetailProduct) {
  return (prod?.variants || []).find(v => String(v.id) === String(state.selectedVariantId)) || null;
}

/** Tách tên phân loại "Màu đen, XL" theo nhóm lựa chọn (Màu sắc / Size) nếu khớp */
function variantGroups(prod) {
  const groups = prod.variation_options || [];
  const vs = prod.variants || [];
  if (groups.length < 2 || vs.length < 2) return null;
  const parts = vs.map(v => v.name.split(',').map(x => x.trim()));
  if (!parts.every(p => p.length === groups.length)) return null;
  return groups.map((g, i) => ({ display: g.display, options: [...new Set(parts.map(p => p[i]))] }));
}

function renderVariantPicker(prod) {
  const vs = prod.variants || [];
  if (vs.length <= 1) return '';
  const sel = selectedVariant(prod);
  const groups = variantGroups(prod);
  if (groups) {
    const chosen = sel ? sel.name.split(',').map(x => x.trim()) : [];
    return groups.map((g, gi) => `
      <div class="variant-group">
        <div class="variant-group-label">${esc(g.display)}:</div>
        <div class="variant-chips">
          ${g.options.map((opt, oi) => {
            // Có biến thể còn hàng khớp lựa chọn này + các nhóm khác đang chọn?
            const ok = vs.some(v => {
              const p = v.name.split(',').map(x => x.trim());
              return v.in_stock && p[gi] === opt && p.every((x, i) => i === gi || !chosen[i] || x === chosen[i]);
            });
            return `<button type="button" class="variant-chip ${chosen[gi] === opt ? 'active' : ''} ${ok ? '' : 'disabled'}" aria-pressed="${chosen[gi] === opt}" ${ok ? `onclick="pickVariantOption(${gi}, ${oi})"` : 'disabled'}>${esc(opt)}</button>`;
          }).join('')}
        </div>
      </div>`).join('');
  }
  return `
    <div class="variant-group">
      <div class="variant-group-label">${esc((prod.variation_options && prod.variation_options[0]?.display) || 'Phân loại')}:</div>
      <div class="variant-chips">
        ${vs.map(v => `<button type="button" class="variant-chip ${String(sel?.id) === String(v.id) ? 'active' : ''} ${v.in_stock ? '' : 'disabled'}" aria-pressed="${String(sel?.id) === String(v.id)}" ${v.in_stock ? `onclick="pickVariant('${v.id}')"` : 'disabled'} title="${v.in_stock ? '' : 'Hết hàng'}">${esc(v.name)}</button>`).join('')}
      </div>
    </div>`;
}

/** Khách quan tâm thật (chọn phân loại / thêm giỏ) → nhờ máy chủ kiểm tra giá & tồn kho món này; đổi thì hiện giá mới ngay. */
const interestChecked = new Set();
function checkInterest(productId, variationId) {
  const key = `${productId}:${variationId || ''}`;
  if (interestChecked.has(key)) return;
  interestChecked.add(key);
  fetch(`/api/products/${Number(productId)}/check`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ variation_id: variationId || null }) })
    .then(r => r.json())
    .then(j => (j.changed && state.activeDetailProduct?.id === productId ? fetch(`/api/products/${Number(productId)}`, { cache: 'no-store' }).then(r => r.json()) : null))
    .then(j => {
      if (!j?.success || state.activeDetailProduct?.id !== productId) return;
      const before = selectedVariant()?.price ?? state.activeDetailProduct.price;
      state.activeDetailProduct = j.data;
      renderDetailModal(j.data);
      const after = selectedVariant()?.price ?? j.data.price;
      if (after !== before) showToast(`Giá vừa cập nhật: ${formatPrice(after)}`);
    })
    .catch(() => {});
}

function pickVariant(id) {
  state.selectedVariantId = id;
  if (state.activeDetailProduct) checkInterest(state.activeDetailProduct.id, id);
  const v = selectedVariant();
  if (v?.image) state.selectedGalleryIndex = -1;
  renderDetailModal(state.activeDetailProduct);
}

function pickVariantOption(groupIndex, optionIndex) {
  const prod = state.activeDetailProduct;
  const option = variantGroups(prod)?.[groupIndex]?.options[optionIndex];
  if (option == null) return;
  const sel = selectedVariant(prod);
  const chosen = sel ? sel.name.split(',').map(x => x.trim()) : [];
  chosen[groupIndex] = option;
  const vs = prod.variants || [];
  const match = vs.find(v => v.name.split(',').map(x => x.trim()).every((x, i) => !chosen[i] || x === chosen[i]) && v.in_stock)
    || vs.find(v => v.name.split(',').map(x => x.trim())[groupIndex] === option && v.in_stock);
  if (match) pickVariant(match.id);
}

function getEffectiveGallery(prod, v) {
  const baseGallery = Array.isArray(prod?.gallery) && prod.gallery.length > 0
    ? prod.gallery.slice()
    : [{ url: prod?.image_hd || prod?.image, thumb: prod?.image }];

  if (v?.image) {
    const existingIdx = baseGallery.findIndex(g => g.url === v.image || g.thumb === v.image);
    if (existingIdx !== -1) {
      return { list: baseGallery, activeIndex: existingIdx };
    } else {
      const vItem = { url: v.image, thumb: v.image };
      return { list: [vItem, ...baseGallery], activeIndex: 0 };
    }
  }

  const curIdx = Math.max(0, Math.min(baseGallery.length - 1, state.selectedGalleryIndex >= 0 ? state.selectedGalleryIndex : 0));
  return { list: baseGallery, activeIndex: curIdx };
}

function renderDetailModal(prod) {
  const v = selectedVariant(prod);
  const { list: gallery, activeIndex } = getEffectiveGallery(prod, v);
  state.selectedGalleryIndex = activeIndex;
  const needsChoice = (prod.variants || []).length > 1;
  const price = v ? v.price : prod.price;
  const original = v ? v.original_price : prod.original_price;
  const discount = v ? v.discount_percent : prod.discount_percent;
  const soldOut = prod.in_stock === false || (needsChoice ? (prod.variants || []).every(x => !x.in_stock) : v ? !v.in_stock : false);
  const canBuy = !soldOut && (!needsChoice || (v && v.in_stock));
  const activeWarranty = (v && v.warranty) || prod.warranty || 'Không bảo hành';

  detailModalBody.innerHTML = `
    <div class="product-detail-grid">
      <div class="detail-gallery">
        <div class="main-preview-box" id="mainMediaBox" aria-label="Album ảnh sản phẩm — Vuốt để chuyển ảnh">
          <div class="gallery-carousel-track" id="galleryCarouselTrack">
            ${gallery.map((item, idx) => `
              <div class="gallery-slide${idx === activeIndex ? ' active' : ''}" data-index="${idx}">
                ${item.is_video ? `
                  <video src="${esc(item.url)}" controls autoplay muted loop playsinline></video>
                ` : `
                  <img src="${esc(item.url)}" alt="${esc(prod.name)} - Ảnh ${idx + 1}" ${idx === activeIndex ? 'id="mainPreviewImg"' : ''} loading="${idx === 0 ? 'eager' : 'lazy'}" onerror="this.onerror=null; this.src='/besi-logo.svg';">
                `}
              </div>
            `).join('')}
          </div>

          ${gallery.length > 1 ? `
            <button type="button" class="gallery-nav-btn prev" onclick="navigateDetailGallery(-1); event.stopPropagation();" aria-label="Xem ảnh trước">
              <i class="fa-solid fa-chevron-left"></i>
            </button>
            <button type="button" class="gallery-nav-btn next" onclick="navigateDetailGallery(1); event.stopPropagation();" aria-label="Xem ảnh tiếp theo">
              <i class="fa-solid fa-chevron-right"></i>
            </button>
            <div class="gallery-counter-badge" id="galleryCounterBadge">
              <span id="galleryCurrentIndex">${activeIndex + 1}</span>/${gallery.length}
            </div>
          ` : ''}
        </div>

        <div class="thumbs-strip">
          ${gallery.map((item, idx) => `
            <button type="button" class="thumb-item ${idx === activeIndex ? 'active' : ''}" aria-label="Xem ${item.is_video ? 'video' : 'ảnh'} ${idx + 1}" aria-pressed="${idx === activeIndex}" onclick="switchDetailMedia(${idx})">
              <img src="${esc(item.thumb || item.url)}" alt="Ảnh ${idx + 1}" onerror="this.onerror=null; this.src='/besi-logo.svg';">
              ${item.is_video ? `<div class="thumb-video-badge"><i class="fa-solid fa-play"></i></div>` : ''}
            </button>
          `).join('')}
        </div>
      </div>

      <div class="detail-info">
        <div class="detail-head-row">
          <div class="detail-brand-badge">
            ${prod.brand ? `<i class="fa-solid fa-gem"></i> Thương hiệu: <strong>${esc(prod.brand.toLowerCase() === 'ulanzi' ? 'Ulanzi' : prod.brand)}</strong>` : `<i class="fa-solid fa-store"></i> ${esc(STORE_BRAND)}`}${prod.is_mall ? ' <span class="detail-mall-pill"><i class="fa-solid fa-crown"></i> Shop Mall</span>' : ''}${prod.has_vat ? ' <span class="detail-vat-pill"><i class="fa-solid fa-file-invoice"></i> Có thể xuất VAT</span>' : ''}
          </div>
          <button type="button" class="detail-copy-link" onclick="copyProductLink()"><i class="fa-solid fa-link"></i> Sao chép link</button>
        </div>
        <h2 class="detail-title">${esc(prod.name)}</h2>

        <div class="detail-meta-row">
          <span>Mã SKU: <strong>${esc(v ? v.sku : prod.sku)}</strong></span>
          <span>•</span>
          ${soldOut
            ? `<span class="stock-status-pill is-out" style="background: rgba(239,68,68,.15); color: #ef4444;"><i class="fa-solid fa-xmark"></i> Tạm hết hàng</span>`
            : needsChoice && v && !v.in_stock
              ? `<span class="stock-status-pill is-out" style="background: rgba(239,68,68,.15); color: #ef4444;"><i class="fa-solid fa-xmark"></i> Phân loại này hết hàng</span>`
              : `<span class="stock-status-pill is-in" style="background: rgba(16,185,129,.15); color: #059669; font-weight: 700;"><i class="fa-solid fa-boxes-stacked"></i> Sẵn kho: <strong style="color: #047857;">${(v && v.stock != null && Number(v.stock) > 0) ? `${v.stock} sản phẩm (Giao ngay)` : (prod.stock != null && Number(prod.stock) > 0) ? `${prod.stock} sản phẩm (Giao ngay)` : 'Còn hàng (Giao ngay toàn quốc)'}</strong></span>`}
        </div>

        ${!soldOut ? `<div class="detail-si-banner${prod.is_flash_sale ? ' is-flash' : ''}"><div class="detail-si-left"><i class="fa-solid ${prod.is_flash_sale ? 'fa-bolt' : 'fa-tags'}"></i> <strong>${isWholesaleView() ? (prod.is_flash_sale ? 'FLASH SALE GIÁ SỈ TẬN KHO' : 'GIÁ SỈ DÀNH CHO BẠN') : (prod.is_flash_sale ? 'FLASH SALE' : 'GIÁ LẺ')}</strong></div>${isWholesaleView() ? (original && original > price ? `<span class="detail-si-save">Rẻ hơn ${formatPrice(original - price)}</span>` : '') : `<button type="button" class="detail-si-save detail-si-login" data-store-action="account">Khách sỉ? Đăng ký xem giá sỉ</button>`}</div>` : ''}
        <div class="detail-pricing-box">
          <span class="detail-price-main">${formatPrice(price)}</span>
          ${original ? `<span class="detail-price-sub">${formatPrice(original)}</span>` : ''}
          ${discount > 0 ? `<span class="saving-tag">Tiết kiệm ${discount}%${original > price ? ` (-${formatPrice(original - price)})` : ''}</span>` : ''}
        </div>

        ${!soldOut ? `<div class="detail-eta" id="detailEta">
          <i class="fa-solid fa-truck-fast" aria-hidden="true"></i>
          <div><span id="detailEtaText">Đang tính ngày giao…</span>
            <label class="detail-eta-to">Giao tới <select id="detailEtaProvince" aria-label="Tỉnh/thành nhận hàng"><option value="">Chọn tỉnh/thành</option></select></label></div>
        </div>` : ''}

        ${(() => {
          const sp = socialProofOf(prod);
          const starsHtml = '<span class="rv-mini-stars" aria-hidden="true">' + [1, 2, 3, 4, 5].map(i => `<i class="fa-${i <= Math.round(sp.avg) ? 'solid' : 'regular'} fa-star"></i>`).join('') + '</span>';
          const parts = [];
          if (sp.count) parts.push(`<span class="ds-rating">${starsHtml} <b>${esc(sp.avgText)}</b> (${sp.count.toLocaleString('vi-VN')} đánh giá)</span>`);
          if (sp.sold) parts.push(`<span class="ds-sold"><i class="fa-solid fa-fire-flame-curved"></i> <b>${esc(formatShopeeSold(sp.sold))}</b></span>`);
          return `<div class="detail-social" id="detailSocial"><div class="ds-line">${parts.join('<span class="ds-dot">·</span>')}</div></div>`;
        })()}
        <ul class="detail-trust" aria-label="Cam kết khi mua">
          ${prod.has_vat ? `<li><i class="fa-solid fa-file-invoice" aria-hidden="true"></i><span><b>Có thể xuất hóa đơn VAT</b> (ghi chú MST khi đặt đơn)</span></li>` : ''}
          <li><i class="fa-solid fa-box-open" aria-hidden="true"></i><span><b>Đồng kiểm 100%</b> đúng mẫu mới trả tiền</span></li>
          <li><i class="fa-solid fa-shield-halved" aria-hidden="true"></i><span><b>Hoàn cọc 100%</b> nếu hết hàng hoặc giao sai</span></li>
          <li><i class="fa-solid fa-rotate-left" aria-hidden="true"></i><span><b>Đổi trả 7 ngày</b> · ${esc(/^Không/i.test(activeWarranty) ? 'Shop chịu phí ship lỗi' : activeWarranty)}</span></li>
        </ul>
        <div class="detail-why-besi">
          <i class="fa-solid fa-circle-check" aria-hidden="true"></i>
          <span>Xuất thẳng tổng kho — <strong>không qua 12–20% phí sàn</strong> nên giá tốt hơn sàn TMĐT. Hỗ trợ đơn hàng: <a href="https://zalo.me/0769888839" target="_blank" rel="noopener"><strong>Zalo 0769888839</strong></a></span>
        </div>

        ${renderVariantPicker(prod)}
        ${needsChoice && !v ? '<div class="variant-hint"><i class="fa-solid fa-hand-pointer"></i> Vui lòng chọn phân loại</div>' : ''}

        <div class="detail-qty-row">
          <span style="font-weight: 700; color: #cbd5e1;">Số lượng mua:</span>
          <div class="qty-stepper">
            <button type="button" aria-label="Giảm số lượng" onclick="changeModalQty(-1)" ${modalQty <= 1 ? 'disabled' : ''}>−</button>
            <span id="modalQtyDisplay">${modalQty}</span>
            <button type="button" aria-label="Tăng số lượng" onclick="changeModalQty(1)">+</button>
          </div>
        </div>


        <div class="detail-actions-row">
          <button class="btn-order-now-large${soldOut ? '' : ' is-urgent-buy'}" onclick="buyFromModalNow()" ${canBuy ? '' : 'disabled'}>
            ${soldOut ? '<i class="fa-solid fa-ban"></i> Tạm hết hàng' : `<span class="urgent-buy-main"><i class="fa-solid fa-bolt"></i> ${isWholesaleView() ? 'Mua ngay giá sỉ' : 'Mua ngay · Cọc chỉ 5%'}</span>`}
          </button>
          <button class="btn-add-cart-large" onclick="addFromModalToCart()" ${canBuy ? '' : 'disabled'}>
            <i class="fa-solid fa-cart-plus"></i> Thêm vào giỏ
          </button>
        </div>
        ${!soldOut ? `<div class="detail-funnel-micro"><i class="fa-solid fa-bolt"></i> Chốt nhanh không rủi ro: <strong>cọc giữ hàng 5% (~${formatPrice(Math.round(price * modalQty * 0.05))})</strong> · kiểm tra chuẩn mới trả 95% · Zalo: <a href="https://zalo.me/0769888839" target="_blank" rel="noopener">0769888839</a></div>` : ''}
      </div>
    </div>

    <div class="detail-tabs-section">
      <div class="detail-tabs-header">
        <button class="tab-btn active" id="tabDescBtn">Mô tả sản phẩm & thông số kỹ thuật</button>
      </div>
      <div class="detail-desc-body">
        ${prod.description || 'Chưa có thông số chi tiết.'}
      </div>
    </div>
    ${!soldOut ? `<div class="detail-sticky-buy">
      <div class="dsb-price"><strong>${formatPrice(price)}</strong>${original && original > price ? `<del>${formatPrice(original)}</del>` : ''}</div>
      <button type="button" class="dsb-cart" onclick="addFromModalToCart()" ${canBuy ? '' : 'disabled'} aria-label="Thêm vào giỏ"><i class="fa-solid fa-cart-plus"></i></button>
      <button type="button" class="dsb-buy" onclick="buyFromModalNow()" ${canBuy ? '' : 'disabled'}>${needsChoice && !v ? 'Chọn phân loại' : (isWholesaleView() ? 'Mua ngay giá sỉ' : 'Mua ngay')}</button>
    </div>` : ''}
  `;
  loadDetailEta(prod.id);
  loadDetailReviews(prod.id);

  setupGallerySwipe(gallery.length, activeIndex);
  window.dispatchEvent(new CustomEvent('storefront:detail-open', { detail: { id: prod.id } }));
}

// Đánh giá THẬT đã duyệt + số đã bán từ đơn thật; không có thì không hiện gì (không bịa)
async function loadDetailReviews(productId) {
  const box = document.getElementById('detailSocial');
  if (!box) return;
  const j = await fetch(`/api/products/${encodeURIComponent(productId)}/reviews`).then(r => r.json()).catch(() => null);
  if (document.getElementById('detailSocial') !== box || !j || !j.success) return;
  const d = j.data;
  const starsOf = n => '<span class="rv-mini-stars" aria-hidden="true">' + [1, 2, 3, 4, 5].map(i => `<i class="fa-${i <= Math.round(n) ? 'solid' : 'regular'} fa-star"></i>`).join('') + '</span>';
  const parts = [];
  if (d.count > 0) parts.push(`<span class="ds-rating">${starsOf(d.average)} <b>${Number(d.average).toFixed(1).replace('.', ',')}</b> (${Number(d.count).toLocaleString('vi-VN')} đánh giá)</span>`);
  if (d.sold > 0) parts.push(`<span class="ds-sold"><i class="fa-solid fa-fire-flame-curved"></i> <b>${esc(formatShopeeSold(d.sold))}</b></span>`);
  if (!parts.length) return;
  box.innerHTML = `<div class="ds-line">${parts.join('<span class="ds-dot">·</span>')}</div>` +
    (d.items.length ? `<details class="ds-reviews"><summary>Xem đánh giá của khách</summary>${d.items.map(r => `
      <div class="ds-review"><div class="ds-review-head">${starsOf(r.rating)} <b>${esc(r.name)}</b> <small>${new Date(r.created_at).toLocaleDateString('vi-VN')}</small></div>${r.comment ? `<p>${esc(r.comment)}</p>` : ''}</div>`).join('')}</details>` : '');
  box.hidden = false;
}

// Ngày giao dự kiến trên trang SP; tỉnh chọn ở đây cũng là tỉnh mặc định ở bước đặt hàng
let provinceListPromise = null;
const provinceList = () => (provinceListPromise ||= fetch('/api/shipping/provinces').then(r => r.json()).then(j => (j.success ? j.data.map(p => p.name) : [])).catch(() => { provinceListPromise = null; return []; }));
async function loadDetailEta(productId) {
  const sel = document.getElementById('detailEtaProvince');
  const txt = document.getElementById('detailEtaText');
  if (!sel || !txt) return;
  const names = await provinceList();
  if (document.getElementById('detailEtaProvince') !== sel) return;
  sel.innerHTML = '<option value="">Chọn tỉnh/thành</option>' + names.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
  try { sel.value = localStorage.getItem(PROVINCE_KEY) || ''; } catch (e) {}
  const run = async () => {
    const pv = sel.value;
    if (!pv) { txt.innerHTML = 'Chọn nơi nhận để xem <b>ngày giao dự kiến</b>'; return; }
    try { localStorage.setItem(PROVINCE_KEY, pv); } catch (e) {}
    txt.textContent = 'Đang tính ngày giao…';
    const j = await fetch(`/api/delivery-eta?product_id=${encodeURIComponent(productId)}&province=${encodeURIComponent(pv)}`).then(r => r.json()).catch(() => null);
    if (document.getElementById('detailEtaText') !== txt) return;
    txt.innerHTML = j && j.success ? `<b>${esc(j.data.text)}</b>` : 'Giao 1–5 ngày tuỳ khu vực';
  };
  sel.onchange = run;
  run();
}

function syncGalleryUI(index, shouldScrollTrack = true) {
  state.selectedGalleryIndex = index;
  const countEl = document.getElementById('galleryCurrentIndex');
  if (countEl) countEl.innerText = index + 1;

  const thumbs = document.querySelectorAll('.thumbs-strip .thumb-item');
  thumbs.forEach((t, i) => {
    const isActive = i === index;
    t.classList.toggle('active', isActive);
    t.setAttribute('aria-pressed', isActive ? 'true' : 'false');
  });
  if (thumbs[index]) {
    thumbs[index].scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }

  if (shouldScrollTrack) {
    const track = document.getElementById('galleryCarouselTrack');
    if (track) {
      const slide = track.children[index];
      if (slide) {
        slide.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'start' });
      } else {
        const slideWidth = track.clientWidth || 1;
        track.scrollTo({ left: index * slideWidth, behavior: 'smooth' });
      }
    }
  }
}

function switchDetailMedia(index) {
  syncGalleryUI(index, true);
}

function navigateDetailGallery(delta) {
  const prod = state.activeDetailProduct;
  if (!prod) return;
  const v = selectedVariant(prod);
  const { list } = getEffectiveGallery(prod, v);
  const total = list.length;
  if (total <= 1) return;

  let cur = state.selectedGalleryIndex >= 0 ? state.selectedGalleryIndex : 0;
  let next = cur + delta;
  if (next < 0) next = total - 1;
  if (next >= total) next = 0;
  switchDetailMedia(next);
}

function setupGallerySwipe(totalCount, initialIndex) {
  const track = document.getElementById('galleryCarouselTrack');
  if (!track || totalCount <= 1) return;

  if (initialIndex > 0) {
    requestAnimationFrame(() => {
      const slide = track.children[initialIndex];
      if (slide) {
        track.scrollLeft = slide.offsetLeft;
      } else {
        const slideWidth = track.clientWidth || 1;
        track.scrollLeft = initialIndex * slideWidth;
      }
    });
  }

  // 1. Đồng bộ khi cuộn / vuốt tự nhiên (hỗ trợ vuốt chạm cảm ứng mobile 60fps)
  let scrollDebounce = null;
  track.addEventListener('scroll', () => {
    clearTimeout(scrollDebounce);
    scrollDebounce = setTimeout(() => {
      const slideWidth = track.clientWidth || 1;
      const cur = Math.round(track.scrollLeft / slideWidth);
      if (cur >= 0 && cur < totalCount && cur !== state.selectedGalleryIndex) {
        syncGalleryUI(cur, false);
      }
    }, 45);
  }, { passive: true });

  // 2. Bắt cử chỉ vuốt nhanh (touch flick) trên điện thoại
  let touchStartX = 0;
  let touchStartY = 0;
  let touchStartTime = 0;
  let isTouchActive = false;

  track.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
    touchStartTime = Date.now();
    isTouchActive = true;
  }, { passive: true });

  track.addEventListener('touchend', (e) => {
    if (!isTouchActive || e.changedTouches.length === 0) return;
    isTouchActive = false;
    const diffX = e.changedTouches[0].clientX - touchStartX;
    const diffY = e.changedTouches[0].clientY - touchStartY;
    const elapsed = Date.now() - touchStartTime;

    if (Math.abs(diffX) > 40 && Math.abs(diffX) > Math.abs(diffY) * 1.2 && elapsed < 500) {
      if (diffX < 0) {
        navigateDetailGallery(1);
      } else {
        navigateDetailGallery(-1);
      }
    }
  }, { passive: true });

  // 3. Hỗ trợ kéo chuột trên máy tính (mouse drag to swipe)
  let isMouseDown = false;
  let mouseStartX = 0;
  let mouseStartScroll = 0;
  let hasDragged = false;

  const onMouseMove = (e) => {
    if (!isMouseDown) return;
    const dx = e.pageX - mouseStartX;
    if (Math.abs(dx) > 6) hasDragged = true;
    track.scrollLeft = mouseStartScroll - dx;
  };

  const onMouseUp = () => {
    if (!isMouseDown) return;
    isMouseDown = false;
    track.classList.remove('is-dragging');
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', onMouseUp);
    if (hasDragged) {
      const slideWidth = track.clientWidth || 1;
      const target = Math.round(track.scrollLeft / slideWidth);
      switchDetailMedia(Math.max(0, Math.min(totalCount - 1, target)));
    }
  };

  track.addEventListener('mousedown', (e) => {
    if (e.target.tagName === 'VIDEO' || e.button !== 0) return;
    isMouseDown = true;
    hasDragged = false;
    mouseStartX = e.pageX;
    mouseStartScroll = track.scrollLeft;
    track.classList.add('is-dragging');
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  });
}

let modalQty = 1;
function changeModalQty(delta) {
  modalQty = Math.max(1, modalQty + delta);
  const el = document.getElementById('modalQtyDisplay');
  if (el) el.innerText = modalQty;
  const buttons = el?.parentElement?.querySelectorAll('button');
  if (buttons?.length === 2) {
    buttons[0].disabled = modalQty <= 1;
    buttons[1].disabled = false;
  }
}

function modalLine() {
  const p = state.activeDetailProduct;
  if (!p || p.in_stock === false) return null;
  const vs = p.variants || [];
  const v = selectedVariant(p);
  if (vs.length > 1 && (!v || !v.in_stock)) {
    showToast('Vui lòng chọn phân loại còn hàng');
    return null;
  }
  return cartLine(p, modalQty, vs.length > 1 ? v : null);
}

function addFromModalToCart() {
  const line = modalLine();
  if (!line) return;
  addLineToCart(line);
  showToast(`Đã thêm <strong>${modalQty}</strong> sản phẩm vào giỏ hàng!`);
  productDetailModal.classList.remove('open');
  clearProductHash();
  modalQty = 1;
  openCartDrawer();
}

function buyFromModalNow() {
  const line = modalLine();
  if (!line) return;
  state.cart = [line];
  updateCartUI();
  productDetailModal.classList.remove('open');
  clearProductHash();
  modalQty = 1;
  openCheckoutModal();
}

closeDetailModalBtn.addEventListener('click', () => {
  detailRequestVersion++;
  productDetailModal.classList.remove('open');
  clearProductHash();
  maybeNudgeDetailBounce();
});

// --- Link sản phẩm thật: /sp/<id>-<slug> (server trả sẵn tiêu đề, ảnh xem trước, dữ liệu cho Google) ---
// besi.com.vn: mọi chữ hiển thị là BESI; tên miền cũ giữ thương hiệu cũ
const STORE_BRAND = /(^|\.)besi\.com\.vn$/i.test(location.hostname) ? 'BESI' : 'Hoàng Minh Store';
const HOME_TITLE = STORE_BRAND === 'BESI'
  ? 'BESI | Sàn mua lẻ giá tốt, nhập sỉ từ nhiều tổng kho'
  : 'Hoàng Minh Store | Tổng Kho Giá Sỉ • Flash Sale Phụ Kiện, Công Nghệ & Gia Dụng';
window.STORE_BRAND = STORE_BRAND;

// Phễu mua hàng ẩn danh (services/funnel.js): không gửi tên, SĐT hay địa chỉ – chỉ tên bước + mã phiên ngẫu nhiên
const FUNNEL_SID = (() => {
  try {
    let s = sessionStorage.getItem('hm_sid');
    if (!s) { s = Math.random().toString(36).slice(2, 10) + Date.now().toString(36); sessionStorage.setItem('hm_sid', s); }
    return s;
  } catch (e) { return ''; }
})();
function trackStep(step) {
  if (!FUNNEL_SID) return;
  const body = JSON.stringify({ s: step, sid: FUNNEL_SID });
  try {
    if (navigator.sendBeacon && navigator.sendBeacon('/api/t', new Blob([body], { type: 'application/json' }))) return;
    fetch('/api/t', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
  } catch (e) {}
}
window.trackStep = trackStep;
trackStep('view');
window.addEventListener('storefront:detail-open', () => trackStep('product'));
window.HOME_TITLE = HOME_TITLE;
function setProductHash(prod) {
  const url = `/sp/${prod.id}-${String(prod.slug || '').slice(0, 80)}`;
  if (location.pathname !== url) history.pushState({ productId: prod.id }, '', url);
  document.title = `${prod.name} | ${STORE_BRAND}`;
}
// Rời trang /sp/ (đóng khung chi tiết): trở lại bố cục cửa hàng bình thường
function leaveProductView() { document.body.classList.remove('is-product-view'); }
function clearProductHash() {
  leaveProductView();
  const targetUrl = typeof buildFilterUrl === 'function' ? buildFilterUrl() : '/';
  if (location.pathname.startsWith('/sp/') || location.hash.startsWith('#/sp/')) history.pushState(null, '', targetUrl);
  document.title = (state.searchQuery ? `Kết quả cho "${state.searchQuery}" | BESI` : HOME_TITLE);
}
function openFromHash() {
  // Hỗ trợ cả link cũ dạng /#/sp/<id>
  const m = location.pathname.match(/^\/sp\/(\d+)/) || location.hash.match(/^#\/sp\/(\d+)/);
  if (m && state.activeDetailProduct?.id !== Number(m[1])) openProductDetail(Number(m[1]));
  else if (!m && productDetailModal.classList.contains('open')) {
    leaveProductView();
    productDetailModal.classList.remove('open');
    state.activeDetailProduct = null;
    document.title = HOME_TITLE;
  }
}
window.addEventListener('popstate', openFromHash);
window.addEventListener('hashchange', openFromHash);
async function copyProductLink() {
  const p = state.activeDetailProduct;
  const canonicalUrl = p ? `${location.origin}/sp/${p.id}-${String(p.slug || '').slice(0, 80)}` : location.href;
  let copied = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(canonicalUrl);
      copied = true;
    }
  } catch (_) {}
  if (!copied) {
    const ta = document.createElement('textarea');
    ta.value = canonicalUrl;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { copied = document.execCommand('copy'); } catch (_) {}
    document.body.removeChild(ta);
  }

  showToast('Đã sao chép link sản phẩm! Bạn có thể dán vào Zalo/Messenger gửi khách.');

  const btn = document.querySelector('.detail-copy-link');
  if (btn) {
    const origHtml = btn.innerHTML;
    btn.innerHTML = '<i class="fa-solid fa-check"></i> Đã chép link!';
    btn.style.color = '#10b981';
    btn.style.borderColor = '#10b981';
    setTimeout(() => {
      btn.innerHTML = origHtml;
      btn.style.color = '';
      btn.style.borderColor = '';
    }, 2500);
  }

  if (navigator.share && window.matchMedia('(max-width: 768px)').matches) {
    try {
      await navigator.share({
        title: p ? p.name : document.title,
        text: p ? `${p.name} - Giá: ${formatPrice(p.price)}` : '',
        url: canonicalUrl
      });
    } catch (_) {}
  }
}

// --- Cart Operations (mỗi dòng = sản phẩm + phân loại) ---
const lineKey = (id, variationId) => `${id}:${variationId || ''}`;

function cartLine(p, quantity, variant = null) {
  const unitPrice = variant ? variant.price : p.price;
  const origPrice = Number(variant ? (variant.original_price || p.original_price) : p.original_price) || 0;
  return {
    key: lineKey(p.id, variant?.id),
    id: p.id,
    variation_id: variant?.id || null,
    variant_name: variant?.name || null,
    name: p.name,
    price: unitPrice,
    original_price: origPrice > unitPrice ? origPrice : 0,
    image: variant?.image || p.image,
    quantity
  };
}

function addLineToCart(line) {
  checkInterest(line.id, line.variation_id);
  trackStep('cart');
  const cached = productCache.get(Number(line.id));
  BesiTracker.trackProduct(cached || line, 6);
  BesiPixel.track('AddToCart', { id: line.id, name: line.name, price: line.price * line.quantity });
  const existing = state.cart.find(i => i.key === line.key);
  if (existing) {
    existing.quantity = existing.quantity + line.quantity;
    existing.price = line.price;
    existing.original_price = line.original_price || 0;
  } else {
    state.cart.push(line);
  }
  updateCartUI();
  window.dispatchEvent(new CustomEvent('storefront:cart-add', { detail: { id:line.id, quantity:line.quantity } }));
}

function saveCart() {
  try { localStorage.setItem(CART_KEY, JSON.stringify(state.cart)); } catch (e) {}
}

function loadCart() {
  try {
    const raw = JSON.parse(localStorage.getItem(CART_KEY) || '[]');
    state.cart = Array.isArray(raw)
      ? raw.filter(i => i && Number.isInteger(i.id) && i.quantity > 0).map(i => ({ ...i, key: lineKey(i.id, i.variation_id) }))
      : [];
  } catch (e) {
    state.cart = [];
  }
}

/** Cập nhật giá/tồn kho trong giỏ theo dữ liệu hiện tại của cửa hàng (kể cả theo phân loại). */
async function refreshCartPrices() {
  if (state.cart.length === 0) return;
  const removed = [];
  const ids = [...new Set(state.cart.map(i => i.id))];
  await Promise.all(ids.map(async id => {
    try {
      const res = await fetch(`/api/products/${id}`);
      const lines = state.cart.filter(i => i.id === id);
      if (res.status === 404) { lines.forEach(l => { l.quantity = 0; removed.push(l.name); }); return; }
      const json = await res.json();
      if (!json.success) return;
      const p = json.data;
      rememberProducts([p]);
      for (const l of lines) {
        const v = l.variation_id ? (p.variants || []).find(x => x.id === l.variation_id) : null;
        if (p.in_stock === false || (l.variation_id && (!v || !v.in_stock))) { l.quantity = 0; removed.push(l.name); continue; }
        l.price = v ? v.price : p.price;
        const orig = Number(v ? (v.original_price || p.original_price) : p.original_price) || 0;
        l.original_price = orig > l.price ? orig : 0;
        l.name = p.name;
      }
    } catch (e) {}
  }));
  state.cart = state.cart.filter(i => i.quantity > 0);
  updateCartUI();
  if (removed.length) showToast(`Đã bỏ khỏi giỏ sản phẩm hết hàng: ${esc(removed.join(', ').slice(0, 80))}`);
}

function buyNowInstant(productId) {
  const product = productCache.get(productId);
  if (!product || product.in_stock === false) return;
  BesiTracker.trackProduct(product, 6);
  if ((product.variant_count || 1) > 1 || (Array.isArray(product.variants) && product.variants.length > 1)) {
    showToast('Vui lòng chọn phân loại (màu/size...) trước khi mua');
    openProductDetail(productId);
    return;
  }
  state.cart = [cartLine(product, 1)];
  updateCartUI();
  openCheckoutModal();
}

function addToCart(productId, notify = true, qty = 1) {
  const product = productCache.get(productId);
  if (!product || product.in_stock === false) return;
  if ((product.variant_count || 1) > 1 || (Array.isArray(product.variants) && product.variants.length > 1)) {
    showToast('Vui lòng chọn phân loại (màu/size...) trước khi mua');
    openProductDetail(productId);
    return;
  }
  addLineToCart(cartLine(product, qty));
  if (notify) openCartDrawer(); // giỏ tự mở và hiện món vừa thêm → không cần thông báo đè lên giỏ
}

function removeCartLine(key) {
  state.cart = state.cart.filter(i => i.key !== key);
  updateCartUI();
}

function updateCartQty(key, delta) {
  const item = state.cart.find(i => i.key === key);
  if (!item) return;
  item.quantity = item.quantity + delta;
  if (item.quantity <= 0) state.cart = state.cart.filter(i => i.key !== key);
  updateCartUI();
}

function updateCartUI() {
  const totalCount = state.cart.reduce((sum, item) => sum + item.quantity, 0);
  const totalAmount = state.cart.reduce((sum, item) => sum + item.quantity * item.price, 0);
  const totalSavings = state.cart.reduce((sum, item) => {
    const orig = Number(item.original_price) || 0;
    return sum + (orig > item.price ? (orig - item.price) * item.quantity : 0);
  }, 0);
  saveCart();

  cartCount.innerText = totalCount;
  drawerCount.innerText = totalCount;
  headerCartTotal.innerText = formatPrice(totalAmount);
  drawerTotalAmount.innerText = formatPrice(totalAmount);
  checkoutBtn.disabled = state.cart.length === 0;

  const savingsRow = document.getElementById('drawerSavingsRow');
  const savingsAmt = document.getElementById('drawerSavingsAmount');
  if (savingsRow && savingsAmt) {
    savingsRow.hidden = !(totalSavings > 0);
    if (totalSavings > 0) savingsAmt.innerText = `-${formatPrice(totalSavings)}`;
  }
  const depositHint = document.getElementById('drawerDepositHint');
  const depositText = document.getElementById('drawerDepositText');
  if (depositHint && depositText) {
    depositHint.hidden = state.cart.length === 0 || !(totalAmount > 0);
    if (!depositHint.hidden) {
      const estDeposit = calcCodDeposit(totalAmount);
      depositText.innerHTML = `Cọc giữ hàng chỉ <strong>${codDepositPct()}% (~${formatPrice(estDeposit)})</strong> · Kiểm tra đúng hàng mới thanh toán 95% còn lại`;
    }
  }
  const checkoutBtnText = document.getElementById('checkoutBtnText');
  if (checkoutBtnText) {
    checkoutBtnText.innerText = state.cart.length > 0 ? 'Đặt ngay · Cọc chỉ 5%' : 'Tiến hành đặt hàng';
  }
  updateCartRecoveryBar(totalCount, totalAmount, totalSavings);

  if (state.cart.length === 0) {
    cartItemsContainer.innerHTML = `
      <div class="cart-empty">
        <span class="cart-empty-icon"><i class="fa-solid fa-basket-shopping"></i></span>
        <h4>Giỏ hàng của bạn đang trống</h4>
        <p>Hãy khám phá các sản phẩm giá tốt nhé!</p>
        <button type="button" class="cart-empty-btn" onclick="closeCartDrawer(); document.getElementById('catalog')?.scrollIntoView({ behavior: 'smooth' })">Mua sắm ngay</button>
      </div>`;
    return;
  }

  cartItemsContainer.innerHTML = state.cart.map(item => `
    <div class="cart-drawer-item">
      <img src="${esc(item.image)}" alt="${esc(item.name)}" onclick="closeCartDrawer(); openProductDetail(${Number(item.id)})">
      <div class="cart-drawer-item-info">
        <div class="cart-line-top">
          <div class="drawer-item-title" onclick="closeCartDrawer(); openProductDetail(${Number(item.id)})">${esc(item.name)}</div>
          <button type="button" class="cart-line-remove" aria-label="Xoá khỏi giỏ" title="Xoá khỏi giỏ" onclick="removeCartLine('${item.key}')"><i class="fa-regular fa-trash-can"></i></button>
        </div>
        ${item.variant_name ? `<div class="drawer-item-variant">Phân loại: ${esc(item.variant_name)}</div>` : ''}
        <div class="drawer-item-price">${formatPrice(item.price)}</div>
        <div class="cart-line-bottom">
          <div class="qty-stepper cart-qty">
            <button type="button" aria-label="Giảm" onclick="updateCartQty('${item.key}', -1)">−</button>
            <span>${item.quantity}</span>
            <button type="button" aria-label="Tăng" onclick="updateCartQty('${item.key}', 1)">+</button>
          </div>
          <span class="cart-line-total">${formatPrice(item.price * item.quantity)}</span>
        </div>
      </div>
    </div>
  `).join('');
}

function openCartDrawer() {
  cartDrawer.classList.add('open');
  cartBackdrop.style.display = 'block';
  const rec = document.getElementById('besiCartRecoveryBar');
  if (rec) rec.hidden = true;
}

function closeCartDrawer() {
  cartDrawer.classList.remove('open');
  cartBackdrop.style.display = 'none';
  updateCartUI();
}

// --- Checkout Modal Flow ---
const provinceSelect = document.getElementById('custProvince');
const summarySubtotal = document.getElementById('summarySubtotal');
const summaryShipping = document.getElementById('summaryShipping');
const summaryShippingNote = document.getElementById('summaryShippingNote');
const summaryEta = document.getElementById('summaryEta');
/** Ngày giao dự kiến (theo kho thật của từng kiện); nhiều kiện thì ghi từng kiện. */
function showEta(q) {
  if (!summaryEta) return;
  const parts = (q && q.shipments || []).filter(s => s.eta);
  const main = q && q.eta && q.eta.text;
  summaryEta.hidden = !main;
  summaryEta.innerHTML = main ? `<i class="fa-solid fa-truck-fast"></i> ${esc(main)}` +
    (parts.length > 1 ? `<small>${parts.map(s => `Kiện ${s.no}: ${esc(s.eta.replace(/^Dự kiến giao /, ''))}`).join(' · ')}</small>` : '') : '';
}
const PROVINCE_KEY = 'hm_province';
const wardSelect = document.getElementById('custWard');
const submitOrderBtn = document.getElementById('submitOrderBtn');
let payOptions = { cod: { enabled: true, maxTotal: 20000000 }, bank: { enabled: false } };
let payOptionsLoaded = false;
let checkoutEstimatedTotal = 0;
let checkoutEstimatedShipping = 0;
let checkoutShippingStatus = 'missing';

// Gõ để tìm phường/xã: lọc danh sách, khớp đúng 1 thì chọn luôn
let wardOptions = [];
const wardFilter = document.getElementById('custWardFilter');
wardFilter?.addEventListener('input', () => {
  const n = plainText(wardFilter.value).replace(/^(phuong|xa|thi tran|dac khu)\s+/, '');
  const keep = wardSelect.value;
  const list = n ? wardOptions.filter(w => plainText(w.name).includes(n)) : wardOptions;
  wardSelect.innerHTML = `<option value="">${list.length ? (n ? `-- ${list.length} kết quả --` : '-- Chọn Phường / Xã --') : 'Không thấy – thử gõ ngắn hơn'}</option>` +
    list.map(w => `<option value="${w.id}">${esc(w.name)}</option>`).join('');
  if (list.length === 1) wardSelect.value = String(list[0].id);
  else if (list.some(w => String(w.id) === keep)) wardSelect.value = keep;
  if (wardSelect.value !== keep) updateCheckoutSummary();
});

async function loadWards(province, keep) {
  if (!province) {
    wardSelect.innerHTML = '<option value="">-- Chọn Tỉnh / Thành phố trước --</option>';
    wardSelect.disabled = true; if (wardFilter) { wardFilter.disabled = true; wardFilter.value = ""; }
    return;
  }
  wardSelect.disabled = true; if (wardFilter) wardFilter.disabled = true;
  wardSelect.innerHTML = '<option value="">Đang tải phường/xã...</option>';
  try {
    const json = await (await fetch(`/api/address/wards?province=${encodeURIComponent(province)}`)).json();
    if (!json.success) throw new Error(json.error);
    if (provinceSelect.value !== province) return;
    wardSelect.innerHTML = '<option value="">-- Chọn Phường / Xã --</option>' + json.data.wards.map(w => `<option value="${w.id}">${esc(w.name)}</option>`).join('');
    wardOptions = json.data.wards;
    if (wardFilter) { wardFilter.value = ''; wardFilter.disabled = false; }
    wardSelect.disabled = false;
    if (keep) wardSelect.value = keep;
  } catch (e) {
    wardSelect.innerHTML = '<option value="">Không tải được phường/xã – thử lại</option>';
  }
}

async function loadPayOptions() {
  payOptionsLoaded = false;
  updatePayButton();
  try {
    const response = await fetch('/api/checkout/options', { cache: 'no-store' });
    if (!response.ok) throw new Error('Không thể lấy phương thức thanh toán');
    const json = await response.json();
    if (!json.success || !json.data?.cod || !json.data?.bank) throw new Error('Cấu hình thanh toán không hợp lệ');
    payOptions = json.data;
    payOptionsLoaded = true;
  } catch (e) { payOptionsLoaded = false; }
  document.getElementById('payOptCod').style.display = payOptionsLoaded && payOptions.cod.enabled ? '' : 'none';
  document.getElementById('payOptBank').style.display = payOptionsLoaded && payOptions.bank.enabled ? '' : 'none';
  const current = document.querySelector('input[name="payMethod"]:checked')?.value;
  const pick = (current === 'BANK' && payOptions.bank.enabled) || !payOptions.cod.enabled ? 'BANK' : 'COD';
  const radio = document.querySelector(`input[name="payMethod"][value="${pick}"]`);
  if (radio) radio.checked = true;
  updatePayButton();
}

function selectedPayMethod() {
  return document.querySelector('input[name="payMethod"]:checked')?.value || 'COD';
}

function paymentReadiness() {
  return window.BesiCheckoutGuard.evaluate(payOptions, selectedPayMethod(),
    checkoutEstimatedTotal, { loaded: payOptionsLoaded, empty: state.cart.length === 0,
      shippingStatus: checkoutShippingStatus });
}
function codDepositPct() {
  const raw = payOptions?.cod?.depositPercent;
  return raw == null ? 5 : Math.max(0, Math.min(100, Number(raw) || 0));
}
function calcCodDeposit(total, shippingFee = 0) {
  const pct = codDepositPct();
  const amt = Number(total) || 0;
  if (!(amt > 0) || !(pct > 0)) return 0;
  const ship = Math.max(0, Math.round(Number(shippingFee) || 0));
  const goods = Math.max(0, amt - ship);
  return Math.min(Math.round(amt), Math.round(goods * pct / 100) + ship);
}
function updatePayButton() {
  const cod = selectedPayMethod() === 'COD';
  const readiness = paymentReadiness();
  submitOrderBtn.disabled = !readiness.allowed;
  const why = checkoutShippingStatus === 'missing'
    ? (provinceSelect.value ? 'Chọn phường/xã để tính phí ship' : 'Chọn tỉnh/thành để tính phí ship')
    : checkoutShippingStatus === 'pending' ? 'Đang tính phí ship…'
      : checkoutShippingStatus === 'error' ? 'Chưa tính được phí ship' : 'Chưa thể đặt hàng';
  const total = checkoutEstimatedTotal > 0 ? ` · ${formatPrice(checkoutEstimatedTotal)}` : '';
  const pct = cod ? codDepositPct() : 0;
  const shipNow = cod && checkoutShippingStatus === 'ready' ? Math.max(0, Math.round(Number(checkoutEstimatedShipping) || 0)) : 0;
  const deposit = cod && checkoutEstimatedTotal > 0 ? calcCodDeposit(checkoutEstimatedTotal, shipNow) : 0;
  const goodsDep = Math.max(0, deposit - shipNow);
  const remaining = Math.max(0, Number(checkoutEstimatedTotal || 0) - deposit);

  const codBox = document.getElementById('codDepositBox');
  if (codBox) {
    codBox.hidden = !(cod && deposit > 0);
    if (deposit > 0) {
      const pctStr = `${pct}%`;
      const lbl = document.getElementById('codDepositPctLabel');
      const spn = document.getElementById('codDepositPctSpan');
      const goodsEl = document.getElementById('summaryCodGoodsDeposit');
      const shipRow = document.getElementById('summaryCodShipRow');
      const shipEl = document.getElementById('summaryCodShip');
      const depEl = document.getElementById('summaryCodDeposit');
      const remEl = document.getElementById('summaryCodRemaining');
      if (lbl) lbl.innerText = pctStr;
      if (spn) spn.innerText = pctStr;
      if (goodsEl) goodsEl.innerText = formatPrice(goodsDep);
      if (shipRow && shipEl) {
        shipRow.hidden = !(shipNow > 0);
        shipEl.innerText = formatPrice(shipNow);
      }
      if (depEl) depEl.innerText = formatPrice(deposit);
      if (remEl) remEl.innerText = formatPrice(remaining);
    }
  }

  submitOrderBtn.innerHTML = !readiness.allowed
    ? `<i class="fa-solid ${checkoutShippingStatus === 'pending' ? 'fa-spinner fa-spin' : 'fa-location-dot'}"></i> ${why}`
    : cod
      ? (deposit > 0
        ? `<i class="fa-solid fa-qrcode"></i> Đặt hàng & cọc ${pct}%${shipNow > 0 ? ' + ship' : ''} (${formatPrice(deposit)})`
        : `<i class="fa-solid fa-check"></i> Đặt hàng${total}`)
      : `<i class="fa-solid fa-qrcode"></i> Đặt hàng & nhận mã QR${total}`;
  const note = document.getElementById('payMethodNote');
  note.innerText = readiness.allowed && cod && deposit > 0
    ? `Chuyển khoản trước ${formatPrice(deposit)} (${pct}% tiền hàng${shipNow > 0 ? ` + ${formatPrice(shipNow)} phí vận chuyển` : ''}) để xác nhận đơn COD; kiểm tra hàng rồi thanh toán ${formatPrice(remaining)} khi nhận.`
    : readiness.note;
  note.style.color = readiness.allowed ? '#66768d' : '#c2410c';
}
document.querySelectorAll('input[name="payMethod"]').forEach(r => r.addEventListener('change', updatePayButton));

async function loadProvinces() {
  try {
    const json = await (await fetch('/api/shipping/provinces')).json();
    if (!json.success) return;
    const byRegion = {};
    for (const p of json.data) (byRegion[p.region_label] ||= []).push(p.name);
    provinceSelect.innerHTML = '<option value="">-- Chọn Tỉnh / Thành phố --</option>' +
      Object.entries(byRegion).map(([label, names]) => `<optgroup label="${esc(label)}">${names.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}</optgroup>`).join('');
    try { provinceSelect.value = localStorage.getItem(PROVINCE_KEY) || ''; } catch (e) {}
  } catch (e) {}
}

let quoteSeq = 0;
let appliedVoucher = { code: '', discount: 0, title: '' };

function syncVoucherSummaryUI() {
  const row = document.getElementById('summaryVoucherRow');
  const codeEl = document.getElementById('summaryVoucherCode');
  const discEl = document.getElementById('summaryVoucherDiscount');
  const clearBtn = document.getElementById('clearVoucherBtn');
  const active = Boolean(appliedVoucher.code) && Number(appliedVoucher.discount) > 0;
  if (row && codeEl && discEl) {
    row.hidden = !active;
    if (active) {
      codeEl.innerText = appliedVoucher.code;
      discEl.innerText = `-${formatPrice(appliedVoucher.discount)}`;
    }
  }
  if (clearBtn) clearBtn.hidden = !appliedVoucher.code;
}

function setVoucherFeedback(text, isError = false) {
  const box = document.getElementById('voucherFeedback');
  if (!box) return;
  if (!text) {
    box.hidden = true;
    box.innerHTML = '';
    box.className = 'voucher-feedback';
    return;
  }
  box.hidden = false;
  box.className = `voucher-feedback ${isError ? 'is-error' : 'is-ok'}`;
  box.innerHTML = isError
    ? `<i class="fa-solid fa-circle-exclamation"></i> ${esc(text)}`
    : `<i class="fa-solid fa-circle-check"></i> ${esc(text)}`;
}

const SAVED_VOUCHER_KEY = 'hm_saved_voucher';
function getSavedVoucherCode() {
  try { return String(localStorage.getItem(SAVED_VOUCHER_KEY) || '').trim().toUpperCase(); } catch (e) { return ''; }
}
function saveVoucherChoice(code) {
  try {
    if (code) localStorage.setItem(SAVED_VOUCHER_KEY, code);
    else localStorage.removeItem(SAVED_VOUCHER_KEY);
  } catch (e) {}
}

function formatVoucherTicket(v) {
  const badge = v.type === 'percent'
    ? `GIẢM ${v.value}%`
    : v.type === 'shipping'
      ? `FREESHIP`
      : `GIẢM ${formatCompactVnd(v.value)}`;
  const desc = v.title || (v.type === 'percent' ? `Giảm ${v.value}%${v.max_discount ? ` tối đa ${formatCompactVnd(v.max_discount)}` : ''}` : v.type === 'shipping' ? `Hỗ trợ ship tới ${formatCompactVnd(v.value)}` : `Giảm ${formatCompactVnd(v.value)}`);
  const minTxt = v.min_order > 0 ? `Đơn từ ${formatCompactVnd(v.min_order)}` : 'Mọi đơn';
  return { badge, desc, minTxt };
}

async function loadStoreVoucherShelf() {
  const shelf = document.getElementById('storeVoucherShelf');
  const track = document.getElementById('storeVoucherTrack');
  if (!shelf || !track) return;
  try {
    const res = await fetch('/api/vouchers/public');
    const json = await res.json();
    const list = json.success && Array.isArray(json.data) ? json.data : [];
    if (!list.length) { shelf.hidden = true; track.innerHTML = ''; return; }
    shelf.hidden = false;
    const saved = getSavedVoucherCode();
    track.innerHTML = list.map(v => {
      const { badge, desc, minTxt } = formatVoucherTicket(v);
      const isSaved = saved === v.code;
      return `
        <div class="svs-ticket">
          <div class="svs-left${v.type === 'shipping' ? ' is-ship' : ''}"><strong>${esc(badge)}</strong></div>
          <div class="svs-body">
            <div class="svs-desc" title="${esc(desc)}">${esc(desc)}</div>
            <div class="svs-cond">${esc(minTxt)}${v.new_customer_only ? ' · Bạn mới' : ''}</div>
            <div class="svs-foot">
              <span class="svs-code">${esc(v.code)}</span>
              <button type="button" class="svs-save-btn${isSaved ? ' is-saved' : ''}" data-save-voucher="${esc(v.code)}">${isSaved ? '✓ Đã lưu' : 'Lưu mã'}</button>
            </div>
          </div>
        </div>`;
    }).join('');
    track.querySelectorAll('[data-save-voucher]').forEach(btn => {
      btn.addEventListener('click', () => {
        const code = btn.dataset.saveVoucher || '';
        saveVoucherChoice(code);
        loadStoreVoucherShelf();
        showToast(`Đã lưu mã <strong>${esc(code)}</strong> — tự áp dụng ở bước đặt hàng!`);
      });
    });
  } catch (e) {
    shelf.hidden = true;
  }
}

async function loadPublicVouchers() {
  const wrap = document.getElementById('voucherPublicChips');
  if (!wrap) return;
  try {
    const res = await fetch('/api/vouchers/public');
    const json = await res.json();
    const list = json.success && Array.isArray(json.data) ? json.data : [];
    if (!list.length) { wrap.hidden = true; wrap.innerHTML = ''; return; }
    wrap.hidden = false;
    wrap.innerHTML = `<span class="vp-hint">Mã hiện có:</span>` + list.map(v => {
      const { desc } = formatVoucherTicket(v);
      return `<button type="button" class="vp-chip" data-voucher-code="${esc(v.code)}" title="${esc(desc)}"><strong>${esc(v.code)}</strong><span>${esc(desc)}</span></button>`;
    }).join('');
    wrap.querySelectorAll('.vp-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        const inp = document.getElementById('voucherInput');
        if (inp) inp.value = btn.dataset.voucherCode || '';
        applyVoucherCode();
      });
    });
  } catch (e) {
    wrap.hidden = true;
  }
}

async function applyVoucherCode() {
  const inp = document.getElementById('voucherInput');
  const btn = document.getElementById('applyVoucherBtn');
  const code = String(inp?.value || '').trim().toUpperCase();
  if (!code) {
    setVoucherFeedback('Vui lòng nhập mã giảm giá.', true);
    inp?.focus();
    return;
  }
  if (!state.cart.length) {
    setVoucherFeedback('Giỏ hàng đang trống.', true);
    return;
  }
  if (inp) inp.value = code;
  if (btn) btn.disabled = true;
  try {
    const res = await fetch('/api/vouchers/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code,
        phone: document.getElementById('custPhone')?.value.trim() || '',
        items: state.cart.map(i => ({ id: i.id, variation_id: i.variation_id, quantity: i.quantity }))
      })
    });
    const json = await res.json();
    if (!json.success || !json.data) {
      appliedVoucher = { code: '', discount: 0, title: '', type: '' };
      setVoucherFeedback(json.error || 'Mã giảm giá không hợp lệ.', true);
      updateCheckoutSummary();
      return;
    }
    const d = json.data;
    appliedVoucher = { code: d.code, discount: Number(d.discount) || 0, title: d.title || '', type: d.type || '' };
    saveVoucherChoice(d.code);
    setVoucherFeedback(
      d.pending_shipping
        ? `Đã chọn mã Freeship ${d.code} — sẽ trừ vào phí ship ngay khi bạn chọn Tỉnh/Phường.`
        : `Đã áp dụng mã ${d.code}: giảm ${formatPrice(d.discount)}${d.title ? ` (${d.title})` : ''}`,
      false
    );
    updateCheckoutSummary();
  } catch (e) {
    setVoucherFeedback('Không kiểm tra được mã giảm giá, vui lòng thử lại.', true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function clearVoucherCode(silent = false) {
  appliedVoucher = { code: '', discount: 0, title: '', type: '' };
  if (!silent) saveVoucherChoice('');
  const inp = document.getElementById('voucherInput');
  if (inp && !silent) inp.value = '';
  setVoucherFeedback('');
  updateCheckoutSummary();
}

document.getElementById('applyVoucherBtn')?.addEventListener('click', applyVoucherCode);
document.getElementById('clearVoucherBtn')?.addEventListener('click', () => clearVoucherCode(false));
document.getElementById('voucherInput')?.addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    e.preventDefault();
    applyVoucherCode();
  }
});

async function updateCheckoutSummary() {
  const totalCount = state.cart.reduce((sum, item) => sum + item.quantity, 0);
  const subtotal = state.cart.reduce((sum, item) => sum + item.quantity * item.price, 0);
  const discNow = appliedVoucher.code ? Math.min(Number(appliedVoucher.discount) || 0, Math.max(0, subtotal - 1000)) : 0;
  checkoutEstimatedTotal = Math.max(0, subtotal - discNow);
  checkoutEstimatedShipping = 0;
  checkoutShippingStatus = state.cart.length && provinceSelect.value && wardSelect.value && !wardSelect.disabled
    ? 'pending' : 'missing';
  document.getElementById('retryShippingQuote').hidden = true;
  syncVoucherSummaryUI();
  updatePayButton();
  summaryCount.innerText = totalCount + ' sản phẩm';
  const summaryItems = document.getElementById('summaryItems');
  if (summaryItems) summaryItems.innerHTML = state.cart.map(i => `
    <div class="summary-item">
      <img src="${esc(i.image)}" alt="">
      <div class="summary-item-name">${esc(i.name)}${i.variant_name ? `<small>${esc(i.variant_name)}</small>` : ''}</div>
      <div class="summary-item-qty">x${i.quantity}</div>
      <div class="summary-item-price">${formatPrice(i.price * i.quantity)}</div>
    </div>`).join('');
  summarySubtotal.innerText = formatPrice(subtotal);
  const checkoutSavings = state.cart.reduce((sum, item) => {
    const orig = Number(item.original_price) || 0;
    return sum + (orig > item.price ? (orig - item.price) * item.quantity : 0);
  }, 0);
  const sumSavRow = document.getElementById('summarySavingsRow');
  const sumSavAmt = document.getElementById('summarySavingsAmount');
  if (sumSavRow && sumSavAmt) {
    sumSavRow.hidden = !(checkoutSavings > 0);
    if (checkoutSavings > 0) sumSavAmt.innerText = `-${formatPrice(checkoutSavings)}`;
  }
  const province = provinceSelect.value;
  const seq = ++quoteSeq;
  if (state.cart.length === 0) {
    summaryShipping.innerText = '0 đ';
    summaryShippingNote.innerText = '';
    showEta(null);
    summaryTotal.innerText = '0 đ';
    return;
  }
  if (!province || !wardSelect.value || wardSelect.disabled) {
    summaryShipping.innerText = !province ? 'Chọn tỉnh/thành để tính' : 'Chọn phường/xã để tính';
    summaryShippingNote.innerText = '';
    showEta(null);
    summaryTotal.innerText = formatPrice(checkoutEstimatedTotal);
    return;
  }
  summaryShipping.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Đang hỏi phí ship từ kho...';
  try {
    const json = await (await fetch('/api/shipping/quote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        province,
        ward_id: Number(wardSelect.value) || null,
        phone: document.getElementById('custPhone')?.value.trim() || '',
        voucher_code: appliedVoucher.code || undefined,
        items: state.cart.map(i => ({ id: i.id, variation_id: i.variation_id, quantity: i.quantity }))
      })
    })).json();
    if (seq !== quoteSeq) return;
    if (!json.success) throw new Error(json.error);
    const q = json.data;
    if (!Number.isFinite(Number(q.fee)) || Number(q.fee) < 0 ||
        !Number.isFinite(Number(q.total)) || Number(q.total) < 0) {
      throw new Error('Phí vận chuyển hoặc tổng tiền trả về không hợp lệ.');
    }
    if (appliedVoucher.code) {
      if (q.voucher_error) {
        appliedVoucher = { code: '', discount: 0, title: '', type: '' };
        setVoucherFeedback(q.voucher_error, true);
      } else {
        appliedVoucher = { code: q.voucher_code || appliedVoucher.code, discount: Number(q.voucher_discount) || 0, title: q.voucher_title || appliedVoucher.title, type: q.voucher_type || appliedVoucher.type };
        if (appliedVoucher.discount > 0) {
          setVoucherFeedback(`Đã áp dụng mã ${appliedVoucher.code}: giảm ${formatPrice(appliedVoucher.discount)}${appliedVoucher.title ? ` (${appliedVoucher.title})` : ''}`, false);
        }
      }
      syncVoucherSummaryUI();
    }
    summaryShipping.innerText = q.fee === 0 ? 'Miễn phí' : formatPrice(q.fee);
    summaryShippingNote.innerText = q.source === 'live' ? `Phí vận chuyển tiêu chuẩn: ${q.detail}` : q.detail;
    checkoutEstimatedTotal = Number(q.total);
    checkoutEstimatedShipping = Math.max(0, (Number(q.fee) || 0) - (Number(q.voucher_shipping_discount) || 0));
    checkoutShippingStatus = 'ready';
    updatePayButton();
    summaryTotal.innerText = formatPrice(checkoutEstimatedTotal);
    showEta(q);
  } catch (e) {
    if (seq !== quoteSeq) return;
    summaryShipping.innerText = 'Không tính được';
    summaryShippingNote.innerText = e.message;
    showEta(null);
    checkoutEstimatedTotal = Math.max(0, subtotal - discNow);
    checkoutEstimatedShipping = 0;
    checkoutShippingStatus = 'error';
    document.getElementById('retryShippingQuote').hidden = false;
    updatePayButton(); // Fail closed: unknown shipping must not permit a COD order.
    summaryTotal.innerText = formatPrice(checkoutEstimatedTotal);
  }
}

provinceSelect.addEventListener('change', () => {
  try { localStorage.setItem(PROVINCE_KEY, provinceSelect.value); } catch (e) {}
  loadWards(provinceSelect.value);
  updateCheckoutSummary();
});
wardSelect.addEventListener('change', updateCheckoutSummary);
document.getElementById('retryShippingQuote').addEventListener('click', updateCheckoutSummary);

function openCheckoutModal() {
  trackStep('checkout');
  BesiPixel.track('InitiateCheckout', {
    value: state.cart.reduce((s, i) => s + i.price * i.quantity, 0),
    num_items: state.cart.reduce((s, i) => s + i.quantity, 0)
  });
  closeCartDrawer();
  const rec = document.getElementById('besiCartRecoveryBar');
  if (rec) rec.hidden = true;
  checkoutModal.classList.add('open');
  if (provinceSelect.value && wardSelect.disabled) loadWards(provinceSelect.value);
  loadPayOptions();
  loadPublicVouchers();
  const vInp = document.getElementById('voucherInput');
  const saved = getSavedVoucherCode();
  if (vInp && !vInp.value && saved && state.cart.length > 0 && !appliedVoucher.code) {
    vInp.value = saved;
    applyVoucherCode();
  }
  updateCheckoutSummary();
}

closeCheckoutBtn.addEventListener('click', () => checkoutModal.classList.remove('open'));
cancelCheckoutBtn.addEventListener('click', () => checkoutModal.classList.remove('open'));

checkoutForm.addEventListener('submit', async e => {
  e.preventDefault();

  const ready = paymentReadiness();
  if (!ready.allowed) {
    showToast(ready.note);
    return;
  }
  if (!wardSelect.value || wardSelect.disabled) {
    showToast('Vui lòng chọn Phường / Xã nhận hàng');
    wardSelect.focus();
    return;
  }

  const customer = {
    name: document.getElementById('custName').value.trim(),
    phone: document.getElementById('custPhone').value.trim(),
    province: provinceSelect.value,
    ward_id: Number(wardSelect.value) || null,
    address: document.getElementById('custAddress').value.trim(),
    note: document.getElementById('custNote').value.trim()
  };
  const submitBtn = checkoutForm.querySelector('[type="submit"]');
  const prevBtnHtml = submitBtn ? submitBtn.innerHTML : '';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Đang kiểm tra giá & tồn kho...';
  }

  try {
    // Gửi mã SP + phân loại + số lượng (+ giá đang thấy để server phát hiện giá vừa đổi); tổng tiền do server tính
    const res = await fetch('/api/orders/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer,
        payment_method: selectedPayMethod(),
        voucher_code: appliedVoucher.code || undefined,
        items: state.cart.map(i => ({ id: i.id, variation_id: i.variation_id, quantity: i.quantity, price: i.price }))
      })
    });
    const json = await res.json();
    if (res.status === 409 && Array.isArray(json.lines)) {
      // Giá / tồn kho vừa thay đổi tại kho: cập nhật giỏ rồi để khách xác nhận lại tổng tiền
      for (const l of json.lines) {
        const line = state.cart.find(i => i.key === lineKey(l.id, l.variation_id));
        if (!line) continue;
        if (!l.in_stock) line.quantity = 0;
        else if (l.price != null) line.price = l.price;
      }
      state.cart = state.cart.filter(i => i.quantity > 0);
      updateCartUI();
      updateCheckoutSummary();
      uiAlert(json.error + '\n\nGiỏ hàng đã được cập nhật theo dữ liệu mới nhất, vui lòng kiểm tra lại tổng tiền và bấm đặt hàng lần nữa.');
      if (state.cart.length === 0) checkoutModal.classList.remove('open');
      return;
    }
    if (!json.success) {
      uiAlert('Không tạo được đơn: ' + json.error);
      return;
    }

    checkoutModal.classList.remove('open');
    rememberOrder(json.orderId, customer.phone);
    trackStep('order');
    BesiPixel.track('Purchase', { orderId: json.orderId, value: Number(json.total_amount) || 0 });
    appliedVoucher = { code: '', discount: 0, title: '' };
    const vInp = document.getElementById('voucherInput');
    if (vInp) vInp.value = '';
    setVoucherFeedback('');
    syncVoucherSummaryUI();
    if (json.payment_method === 'COD' && !json.requires_deposit && !(Number(json.deposit_amount) > 0)) {
      state.cart = [];
      updateCartUI();
      openTrackModal({ id: json.orderId, phone: customer.phone });
      await trackOrder(json.orderId, customer.phone);
      trackResult.insertAdjacentHTML('afterbegin', `<div class="cod-success"><i class="fa-solid fa-circle-check"></i><div><strong>Đặt hàng thành công!</strong><br>Bạn thanh toán <strong>${formatPrice(json.total_amount)}</strong> khi nhận hàng. Lưu mã đơn <strong>${esc(json.orderId)}</strong> để tra cứu.</div></div>`);
      return;
    }
    state.activeOrder = json.orderId;
    state.activeOrderKey = json.access_key || '';
    state.activeOrderMeta = json;
    openRealtimeQrModal();
    socket.emit('join-order', { orderId: json.orderId, key: state.activeOrderKey });
    // Đề phòng QR được tạo trước khi socket kịp vào phòng: hỏi lại trạng thái đơn
    setTimeout(() => pollOrderOnce(json.orderId), 2500);
  } catch (err) {
    uiAlert('Không thể kết nối máy chủ: ' + err.message);
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      if (prevBtnHtml) submitBtn.innerHTML = prevBtnHtml;
      updatePayButton();
    }
  }
});

async function pollOrderOnce(orderId) {
  if (state.activeOrder !== orderId || !qrStageConnecting || qrStageConnecting.classList.contains('hidden')) return;
  try {
    const json = await (await fetch(`/api/orders/${orderId}`, { headers: { 'X-Order-Key': state.activeOrderKey || '' } })).json();
    if (json.success && json.data.payment) {
      showQr({
        orderId,
        qr: json.data.payment,
        payment_method: json.data.payment_method,
        total_amount: json.data.total_amount,
        deposit_percent: json.data.deposit_percent,
        deposit_amount: json.data.deposit_amount,
        cod_amount: json.data.cod_amount
      });
    }
    else setTimeout(() => pollOrderOnce(orderId), 2000);
  } catch (e) {}
}

// --- VietQR Realtime Modal ---
function openRealtimeQrModal() {
  qrStageConnecting.classList.remove('hidden');
  qrStageReady.classList.add('hidden');
  qrStageSuccess.classList.add('hidden');
  reportPaidBtn.disabled = false;
  const meta = state.activeOrderMeta;
  const isCodDeposit = meta?.payment_method === 'COD' && Number(meta?.deposit_amount) > 0;
  reportPaidBtn.innerHTML = isCodDeposit
    ? '<i class="fa-solid fa-paper-plane"></i> Tôi Đã Chuyển Cọc 5%'
    : '<i class="fa-solid fa-paper-plane"></i> Tôi Đã Chuyển Khoản';
  const successTitle = qrStageSuccess?.querySelector('.success-title');
  if (successTitle) successTitle.innerText = isCodDeposit ? 'Xác Nhận Cọc 5% Thành Công!' : 'Thanh Toán Thành Công!';
  qrModal.classList.add('open');
}

function closeRealtimeQrModal() {
  qrModal.classList.remove('open');
  if (state.countdownInterval) clearInterval(state.countdownInterval);
}

closeQrModalBtn.addEventListener('click', closeRealtimeQrModal);

function startCountdown(durationSeconds = 900) {
  if (state.countdownInterval) clearInterval(state.countdownInterval);
  let remaining = durationSeconds;
  const timerEl = document.getElementById('countdownTimer');

  state.countdownInterval = setInterval(() => {
    remaining--;
    if (remaining <= 0) {
      clearInterval(state.countdownInterval);
      timerEl.innerText = 'Đã hết hạn!';
      return;
    }
    const mins = Math.floor(remaining / 60);
    const secs = remaining % 60;
    timerEl.innerText = `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }, 1000);
}

function showQr(data) {
  if (!data.qr || data.orderId !== state.activeOrder) return;
  qrStageConnecting.classList.add('hidden');
  qrStageReady.classList.remove('hidden');

  document.getElementById('qrHmCode').innerText = data.orderId;

  const qr = data.qr;
  const meta = { ...(state.activeOrderMeta || {}), ...data };
  const isCodDeposit = meta.payment_method === 'COD' && Number(meta.deposit_amount || qr.amount) > 0 && Number(meta.total_amount || 0) > Number(qr.amount);
  const modeBadge = document.getElementById('qrModeBadge');
  const codBreakdown = document.getElementById('qrCodBreakdown');
  const alertText = document.getElementById('qrAlertText');

  if (modeBadge) modeBadge.hidden = !isCodDeposit;
  if (codBreakdown) {
    if (isCodDeposit) {
      const totalAmt = Number(meta.total_amount) || 0;
      const depAmt = Number(meta.deposit_amount || qr.amount) || 0;
      const remAmt = meta.cod_amount != null ? Number(meta.cod_amount) : Math.max(0, totalAmt - depAmt);
      const pct = Number(meta.deposit_percent) || 5;
      const shipAmt = Math.max(0, (Number(meta.shipping_fee) || 0) - (Number(meta.voucher_shipping_discount) || 0));
      codBreakdown.hidden = false;
      codBreakdown.innerHTML = `
        <div class="qr-cod-row"><span>Tổng đơn hàng:</span><strong>${formatPrice(totalAmt)}</strong></div>
        <div class="qr-cod-row is-deposit"><span>Thanh toán trước (${pct}% tiền hàng${shipAmt > 0 ? ' + phí ship' : ''}):</span><strong>${formatPrice(depAmt)}</strong></div>
        <div class="qr-cod-row"><span>Thanh toán khi nhận hàng (95% tiền hàng):</span><strong>${formatPrice(remAmt)}</strong></div>
      `;
    } else {
      codBreakdown.hidden = true;
      codBreakdown.innerHTML = '';
    }
  }
  if (alertText) {
    alertText.innerHTML = isCodDeposit
      ? 'Vui lòng chuyển khoản trước (5% tiền hàng + phí vận chuyển) theo <strong>chính xác số tiền và nội dung chuyển khoản</strong> để xác nhận đơn COD. Phần còn lại thanh toán khi nhận hàng — <strong>cam kết hoàn cọc 100% trong ngày</strong> qua Zalo 0769888839 nếu hết hàng hoặc không đúng mô tả.'
      : 'Vui lòng chuyển <strong>chính xác số tiền và nội dung chuyển khoản</strong>. Đơn hàng được xuất kho ngay khi cửa hàng xác nhận đã nhận tiền.';
  }
  if (isCodDeposit && reportPaidBtn && !reportPaidBtn.disabled) {
    reportPaidBtn.innerHTML = '<i class="fa-solid fa-paper-plane"></i> Tôi Đã Chuyển Khoản Cọc &amp; Ship';
  }

  document.getElementById('qrImage').src = qr.qr_image_url;
  document.getElementById('qrBankName').innerText = qr.bank_name || '';
  document.getElementById('qrAccountNo').innerText = qr.account_number || '';
  document.getElementById('qrAccountName').innerText = qr.account_name || '';
  document.getElementById('qrAmount').innerText = formatPrice(qr.amount);
  document.getElementById('qrRawAmount').value = qr.amount;
  document.getElementById('qrMemo').innerText = qr.transfer_content;

  startCountdown(qr.expires_in_seconds || 900);
}

// --- Socket.IO Listeners ---
socket.on('ORDER_STATUS_UPDATE', data => {
  const statusEl = document.getElementById('connectingStatusText');
  if (statusEl && data.message) statusEl.innerText = data.message;
});

socket.on('ORDER_QR_READY', showQr);

socket.on('ORDER_EXPIRED', data => {
  if (data.orderId !== state.activeOrder) return;
  if (state.countdownInterval) clearInterval(state.countdownInterval);
  const timerEl = document.getElementById('countdownTimer');
  if (timerEl) timerEl.innerText = 'Đơn đã huỷ';
  reportPaidBtn.disabled = true;
  reportPaidBtn.innerHTML = '<i class="fa-solid fa-ban"></i> Đơn đã huỷ do quá hạn';
  const alertText = document.getElementById('qrAlertText');
  if (alertText) alertText.innerHTML = `<span style="color:#ef4444;">${esc(data.message)}</span> <strong>Vui lòng KHÔNG chuyển khoản cho đơn này.</strong>`;
});

socket.on('PAYMENT_CONFIRMED', data => {
  if (data.orderId !== state.activeOrder) return;
  qrStageReady.classList.add('hidden');
  qrStageSuccess.classList.remove('hidden');
  if (state.countdownInterval) clearInterval(state.countdownInterval);

  const isCodDeposit = data.payment_method === 'COD' && Number(data.deposit_amount) > 0;
  const successTitle = qrStageSuccess?.querySelector('.success-title');
  if (successTitle) successTitle.innerText = isCodDeposit ? 'Xác Nhận Cọc 5% Thành Công!' : 'Thanh Toán Thành Công!';
  document.getElementById('successOrderId').innerText = data.orderId;
  document.getElementById('successDesc').innerText = data.message;

  state.cart = [];
  updateCartUI();
});

/**
 * Cập nhật tại chỗ khi kho đổi giá / tồn kho (server đẩy qua socket `PRODUCTS_UPDATED`):
 * lưới sản phẩm, giỏ hàng và cửa sổ chi tiết đang mở – không tải lại cả trang.
 */
function applyProductPatches(patches) {
  if (!Array.isArray(patches) || patches.length === 0) return;
  let gridDirty = false;
  const cartNotes = [];
  for (const patch of patches) {
    const cached = productCache.get(patch.id);
    if (cached) Object.assign(cached, patch);
    const inGrid = state.products.find(p => p.id === patch.id);
    if (inGrid) {
      Object.assign(inGrid, patch);
      gridDirty = true;
    }
    for (const line of state.cart.filter(i => i.id === patch.id)) {
      if (patch.in_stock === false) {
        line.quantity = 0;
        cartNotes.push(`"${patch.name}" vừa hết hàng`);
      } else if (!line.variation_id && patch.price !== line.price) {
        cartNotes.push(`"${patch.name}" đổi giá ${formatPrice(line.price)} → ${formatPrice(patch.price)}`);
        line.price = patch.price;
      }
    }
    if (state.activeDetailProduct?.id === patch.id && productDetailModal.classList.contains('open')) {
      // Giá theo phân loại có thể đã đổi → tải lại chi tiết để lấy giá mới của từng phân loại
      const keepVariant = state.selectedVariantId;
      fetch(`/api/products/${patch.id}`).then(r => r.json()).then(j => {
        if (!j.success || state.activeDetailProduct?.id !== patch.id) return;
        state.activeDetailProduct = j.data;
        state.selectedVariantId = keepVariant;
        renderDetailModal(j.data);
      }).catch(() => {});
    }
  }
  state.cart = state.cart.filter(i => i.quantity > 0);
  if (gridDirty) {
    renderProducts();
    window.dispatchEvent(new CustomEvent('storefront:products', { detail: { products: state.products } }));
  }
  if (cartNotes.length) {
    updateCartUI();
    showToast(esc(cartNotes.join(' · ').slice(0, 160)));
  }
}

socket.on('PRODUCTS_UPDATED', data => {
  applyProductPatches(data.items);
  setLiveStamp(data.at);
});

socket.on('REALTIME_HEARTBEAT', data => setLiveStamp(data?.stock?.lastOk || data?.lastSyncTime));

function setLiveStamp(at) {
  if (!at) return;
  let el = document.getElementById('liveSyncStamp');
  if (!el) {
    el = document.createElement('span');
    el.id = 'liveSyncStamp';
    el.className = 'catalog-badge live-sync-badge';
    catalogCount.insertAdjacentElement('afterend', el);
  }
  el.innerHTML = `<span class="live-dot"></span> Tồn kho & giá cập nhật lúc ${new Date(at).toLocaleTimeString('vi-VN')}`;
  el.style.visibility = '';
}

fetch('/api/realtime/status').then(r => r.json()).then(j => j.success && setLiveStamp(j.data.stock?.lastOk || j.data.lastSyncTime)).catch(() => {});

// Khách chỉ BÁO đã chuyển khoản; cửa hàng đối soát rồi mới xác nhận (trước đây nút này tự đánh dấu "đã thanh toán")
reportPaidBtn.addEventListener('click', async () => {
  if (!state.activeOrder) return;
  reportPaidBtn.disabled = true;
  reportPaidBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Đang gửi...';

  try {
    const res = await fetch(`/api/orders/${state.activeOrder}/report-paid`, { method: 'POST', headers: { 'X-Order-Key': state.activeOrderKey || '' } });
    const json = await res.json();
    if (!json.success) throw new Error(json.error);
    const isCodDep = json.data?.payment_method === 'COD' && Number(json.data?.deposit_amount) > 0;
    reportPaidBtn.innerHTML = '<i class="fa-solid fa-hourglass-half"></i> Đang chờ cửa hàng xác nhận';
    const alertText = document.getElementById('qrAlertText');
    if (alertText) {
      alertText.innerHTML = isCodDep
        ? `Đã ghi nhận thông báo chuyển khoản cọc 5% cho đơn <strong>${esc(state.activeOrder)}</strong>. Cửa hàng sẽ xác nhận và xuất kho ngay – bạn có thể đóng cửa sổ hoặc liên hệ <a href="https://zalo.me/0769888839" target="_blank" rel="noopener">Zalo hỗ trợ 0769888839</a>.`
        : `Đã ghi nhận thông báo chuyển khoản cho đơn <strong>${esc(state.activeOrder)}</strong>. Màn hình sẽ tự cập nhật khi cửa hàng xác nhận đã nhận tiền – bạn có thể đóng cửa sổ, đơn hàng vẫn được giữ.`;
    }
    state.cart = [];
    updateCartUI();
  } catch (e) {
    uiAlert('Lỗi: ' + e.message);
    const meta = state.activeOrderMeta;
    const isCodDep = meta?.payment_method === 'COD' && Number(meta?.deposit_amount) > 0;
    reportPaidBtn.innerHTML = isCodDep
      ? '<i class="fa-solid fa-paper-plane"></i> Tôi Đã Chuyển Cọc 5%'
      : '<i class="fa-solid fa-paper-plane"></i> Tôi Đã Chuyển Khoản';
    reportPaidBtn.disabled = false;
  }
});

finishOrderBtn.addEventListener('click', () => {
  closeRealtimeQrModal();
  state.activeOrder = null;
});

// --- Accessible search suggestions; no stale async results ---
let searchDebounceTimer = null;
let searchRequestSeq = 0;
searchDropdown.setAttribute('role', 'listbox');
searchDropdown.setAttribute('aria-label', 'Gợi ý sản phẩm');
searchInput.setAttribute('aria-controls', 'searchDropdown');
searchInput.setAttribute('aria-expanded', 'false');
searchInput.setAttribute('aria-autocomplete', 'list');
searchClearBtn.setAttribute('aria-label', 'Xóa tìm kiếm');

function hideSearchSuggestions(){
  searchDropdown.classList.add('hidden');
  searchInput.setAttribute('aria-expanded', 'false');
}
function showSearchSuggestions(){
  searchDropdown.classList.remove('hidden');
  searchInput.setAttribute('aria-expanded', 'true');
}
// Tìm gần đây (lưu trên máy khách) + danh mục phổ biến – hiện khi bấm vào ô tìm mà chưa gõ
const RECENT_Q_KEY = 'hm_recent_q';
const plainText = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').trim();
function recentSearches() {
  try { const a = JSON.parse(localStorage.getItem(RECENT_Q_KEY) || '[]'); return Array.isArray(a) ? a.filter(x => typeof x === 'string').slice(0, 8) : []; } catch (e) { return []; }
}
function rememberSearch(q) {
  const v = String(q || '').trim().slice(0, 60);
  if (v.length < 2) return;
  try { localStorage.setItem(RECENT_Q_KEY, JSON.stringify([v, ...recentSearches().filter(x => plainText(x) !== plainText(v))].slice(0, 8))); } catch (e) {}
}
const catHref = c => `/danh-muc/${c.id}-${slugifyQuery(c.name)}`;
function renderSearchStart() {
  const recent = recentSearches();
  const cats = (state.categories || []).filter(c => !c.parent_id && (c.product_count ?? 1) > 0)
    .sort((a, b) => (b.product_count || 0) - (a.product_count || 0)).slice(0, 8);
  if (!recent.length && !cats.length) { hideSearchSuggestions(); return; }
  searchDropdown.innerHTML =
    (recent.length ? `<div class="sg-head"><span>Tìm gần đây</span><button type="button" class="sg-clear" data-recent-clear>Xoá</button></div>
      <div class="sg-chips">${recent.map(q => `<button type="button" class="sg-chip" data-recent="${esc(q)}"><i class="fa-solid fa-clock-rotate-left"></i> ${esc(q)}</button>`).join('')}</div>` : '') +
    (cats.length ? `<div class="sg-head"><span>Danh mục phổ biến</span></div>
      <div class="sg-chips">${cats.map(c => `<a class="sg-chip" href="${esc(catHref(c))}" data-cat-go="${esc(c.id)}"><i class="fa-solid ${typeof categoryIcon === 'function' ? categoryIcon(c.name) : 'fa-tag'}"></i> ${esc(c.name)}</a>`).join('')}</div>` : '');
  showSearchSuggestions();
}
function matchingFacets(q) {
  const n = plainText(q);
  const cats = (state.categories || []).filter(c => (c.product_count ?? 1) > 0 && plainText(c.name).includes(n))
    .sort((a, b) => (b.product_count || 0) - (a.product_count || 0)).slice(0, 3);
  const brands = (state.brands || []).filter(b => plainText(b.name).includes(n)).slice(0, 2);
  return cats.map(c => `<a class="sg-row" href="${esc(catHref(c))}" data-cat-go="${esc(c.id)}"><i class="fa-solid fa-layer-group"></i><span>Danh mục <b>${esc(c.name)}</b></span><small>${Number(c.product_count || 0).toLocaleString('vi-VN')} SP</small></a>`).join('') +
    brands.map(b => `<button type="button" class="sg-row" data-brand-go="${esc(b.name)}"><i class="fa-solid fa-gem"></i><span>Thương hiệu <b>${esc(b.name)}</b></span><small>${Number(b.count || 0).toLocaleString('vi-VN')} SP</small></button>`).join('');
}
function applyBrand(name) {
  const pill = [...document.querySelectorAll('#brandPills .brand-pill')].find(b => b.getAttribute('data-brand') === name);
  if (pill) { pill.click(); return; }
  state.currentBrand = name; state.currentPage = 1; state.searchQuery = ''; searchInput.value = '';
  catalogTitle.innerText = `Thương hiệu ${name} chính hãng`;
  syncFilterUrl({ push: true });
  fetchProducts();
}
searchInput.addEventListener('focus', () => { if (!searchInput.value.trim()) renderSearchStart(); });

searchInput.addEventListener('input',e=>{
  const q=e.target.value.trim();
  searchClearBtn.classList.toggle('hidden',q.length===0);
  const seq=++searchRequestSeq;
  clearTimeout(searchDebounceTimer);
  if(!q){renderSearchStart();return;}
  if(q.length<2){hideSearchSuggestions();return;}
  searchDebounceTimer=setTimeout(async()=>{
    try{
      const res=await fetch('/api/products?search='+encodeURIComponent(q)+'&limit=6');
      const json=await res.json();
      if(seq!==searchRequestSeq || searchInput.value.trim()!==q)return;
      if(json.success&&Array.isArray(json.data)&&json.data.length){
        rememberProducts(json.data);
        searchDropdown.innerHTML=matchingFacets(q)+json.data.map(item=>{
          const id=Number(item.id);
          if(!Number.isSafeInteger(id)||id<1)return '';
          return '<button type="button" role="option" class="search-item-preview" data-preview-id="'+id+
            '" aria-label="Xem '+esc(item.name)+'"><img src="'+esc(item.image)+'" alt="" loading="lazy">'+
            '<span class="search-item-info"><span class="search-item-title">'+esc(item.name)+
            '</span><span class="search-item-price">'+formatPrice(item.price)+(item.in_stock===false?' · Hết hàng':'')+
            '</span></span><i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i></button>';
        }).join('')+`<button type="button" class="sg-all" data-search-all><i class="fa-solid fa-magnifying-glass"></i> Xem tất cả kết quả cho “${esc(q)}”</button>`;
      }else{
        const facets=matchingFacets(q);
        searchDropdown.innerHTML=facets||'<div class="search-empty-state">Không tìm thấy sản phẩm phù hợp. Thử từ khoá ngắn hơn, ví dụ "sạc", "tai nghe".</div>';
      }
      showSearchSuggestions();
    }catch(_){if(seq===searchRequestSeq)hideSearchSuggestions();}
  },250);
});
searchDropdown.addEventListener('click',e=>{
  const recent=e.target.closest('[data-recent]');
  if(recent){searchInput.value=recent.dataset.recent;searchClearBtn.classList.remove('hidden');runSearch();return;}
  if(e.target.closest('[data-recent-clear]')){try{localStorage.removeItem(RECENT_Q_KEY);}catch(_){}renderSearchStart();return;}
  if(e.target.closest('[data-search-all]')){runSearch();return;}
  const brand=e.target.closest('[data-brand-go]');
  if(brand){hideSearchSuggestions();applyBrand(brand.dataset.brandGo);return;}
  if(e.target.closest('[data-cat-go]')){searchRequestSeq++;searchInput.value='';searchClearBtn.classList.add('hidden');hideSearchSuggestions();return;}
  const btn=e.target.closest('[data-preview-id]');
  const id=Number(btn?.dataset.previewId);
  if(!Number.isSafeInteger(id)||id<1)return;
  searchRequestSeq++;
  hideSearchSuggestions();
  openProductDetail(id);
});
searchInput.addEventListener('keydown',e=>{
  if(e.key==='ArrowDown'&&!searchDropdown.classList.contains('hidden')){
    const btn=searchDropdown.querySelector('[data-preview-id]');
    if(btn){e.preventDefault();btn.focus();}
  }
  if(e.key==='Escape'){e.preventDefault();hideSearchSuggestions();}
});
searchDropdown.addEventListener('keydown',e=>{
  const focused=e.target.closest('[data-preview-id]');
  if(!focused)return;
  const items=[...searchDropdown.querySelectorAll('[data-preview-id]')];
  const at=items.indexOf(focused);
  if(e.key==='Escape'){
    e.preventDefault();hideSearchSuggestions();searchInput.focus();
  }else if(e.key==='ArrowDown'){
    e.preventDefault();items[Math.min(at+1,items.length-1)]?.focus();
  }else if(e.key==='ArrowUp'){
    e.preventDefault();
    if(at<=0)searchInput.focus(); else items[at-1]?.focus();
  }
});
searchClearBtn.addEventListener('click',()=>{
  searchRequestSeq++;
  clearTimeout(searchDebounceTimer);
  searchInput.value='';
  searchClearBtn.classList.add('hidden');
  hideSearchSuggestions();
  state.searchQuery='';
  state.currentPage=1;
  catalogTitle.innerText='Tất Cả Sản Phẩm';
  syncFilterUrl({ push: true });
  fetchProducts();
  searchInput.focus();
});
document.addEventListener('click',e=>{
  if(!e.target.closest('.search-wrapper'))hideSearchSuggestions();
});
function runSearch(){
  searchRequestSeq++;
  clearTimeout(searchDebounceTimer);
  hideSearchSuggestions();
  state.searchQuery=searchInput.value.trim();
  rememberSearch(state.searchQuery);
  BesiTracker.trackSearch(state.searchQuery);
  if (state.searchQuery) BesiPixel.track('Search', { search: state.searchQuery });
  state.currentPage=1;
  state.currentBrand='all';
  state.currentCategory='all';
  const brandPills = document.getElementById('brandPills');
  if (brandPills) {
    brandPills.querySelectorAll('.brand-pill').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-brand') === 'all');
    });
  }
  const catContainer = document.getElementById('categoriesContainer');
  if (catContainer) {
    catContainer.querySelectorAll('.cat-btn').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-id') === 'all');
    });
  }
  catalogTitle.innerText=state.searchQuery?'Kết quả cho "'+state.searchQuery+'"':'Tất Cả Sản Phẩm';
  syncFilterUrl({ push: true });
  fetchProducts();
  const catalogEl = document.getElementById('catalog');
  if (catalogEl) {
    catalogEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}
searchBtn.addEventListener('click',runSearch);
searchInput.addEventListener('keyup',e=>{
  if(e.key==='Enter')runSearch();
});

// --- Filter & Sorting Handlers ---
sortSelect.addEventListener('change', () => {
  state.sort = sortSelect.value;
  state.currentPage = 1;
  syncFilterUrl({ push: true });
  fetchProducts();
});

pricePills.forEach(pill => {
  pill.addEventListener('click', () => {
    pricePills.forEach(p => p.classList.remove('active'));
    pill.classList.add('active');
    state.minPrice = pill.getAttribute('data-min') || '';
    state.maxPrice = pill.getAttribute('data-max') || '';
    state.flashSaleOnly = pill.getAttribute('data-flash') === '1';
    if (state.currentCategory === 'all' && !state.searchQuery) {
      catalogTitle.innerText = state.flashSaleOnly ? '⚡ Đang Flash Sale Giá Sỉ' : (state.maxPrice === '99000' ? '🔥 Xả Kho Đồng Giá Dưới 99K' : (state.vatOnly ? '🧾 Sản phẩm có thể xuất VAT' : 'Bảng Giá Sỉ Toàn Kho'));
    }
    state.currentPage = 1;
    syncFilterUrl({ push: true });
    fetchProducts();
  });
});

/** Nhãn "Có thể xuất VAT" trên thẻ / chi tiết / gợi ý: bấm vào là lọc luôn (trước đây chỉ là nhãn tĩnh, khách không biết lọc ở đâu). */
document.addEventListener('click', (e) => {
  const tag = e.target.closest('.vat-pill, .detail-vat-pill, .besi-pick-vat');
  if (!tag || tag.closest('#vatFilterPill, .bfs-pill')) return;
  e.preventDefault();
  e.stopPropagation();
  if (!vatFilterPill) { window.location.href = '/?vat=1'; return; }
  document.getElementById('closeDetailModalBtn')?.click();
  if (state.currentCategory !== 'all') document.querySelector('#categoriesContainer .cat-btn[data-id="all"]')?.click();
  if (!state.vatOnly) vatFilterPill.click();
  setTimeout(() => document.querySelector('.filter-bar')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
}, true);

if (vatFilterPill) {
  vatFilterPill.addEventListener('click', () => {
    state.vatOnly = !state.vatOnly;
    vatFilterPill.classList.toggle('active', state.vatOnly);
    vatFilterPill.setAttribute('aria-pressed', state.vatOnly ? 'true' : 'false');
    if (state.currentCategory === 'all' && !state.searchQuery && !state.flashSaleOnly && !state.maxPrice) {
      catalogTitle.innerText = state.vatOnly ? '🧾 Sản phẩm có thể xuất VAT' : 'Bảng Giá Sỉ Toàn Kho';
    }
    state.currentPage = 1;
    syncFilterUrl({ push: true });
    fetchProducts();
  });
}

// --- URL Synchronization & Shareable Filter Links ---
function slugifyQuery(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
}

/**
 * Link gọn, đọc được, dán Zalo/Facebook không ra %E1%BB…:
 *   /danh-muc/<id>-<ten>  /thuong-hieu/<ten>  /tim-kiem/<tu-khoa>  (ghép được, theo thứ tự này)
 * Giá / sắp xếp / flash sale vẫn là ?min=&max=&sort=&flash= (chỉ chữ số, không dấu).
 * Link cũ /?q=…&danh-muc=…&brand=… vẫn mở được (parseFilterLocation).
 */
function buildFilterUrl() {
  const parts = [];
  const sp = new URLSearchParams();
  if (state.currentCategory && state.currentCategory !== 'all') {
    const cat = Array.isArray(state.categories) ? state.categories.find(c => String(c.id) === String(state.currentCategory)) : null;
    parts.push('danh-muc', `${state.currentCategory}${cat ? '-' + slugifyQuery(cat.name) : ''}`);
  }
  if (state.currentBrand && state.currentBrand !== 'all') {
    const b = slugifyQuery(state.currentBrand);
    if (b) parts.push('thuong-hieu', b);
    else sp.set('brand', state.currentBrand);
  }
  const q = (state.searchQuery || '').trim();
  if (q) {
    const s = slugifyQuery(q);
    if (s) parts.push('tim-kiem', s);
    else sp.set('q', q); // từ khoá toàn ký hiệu: giữ nguyên
  }
  if (state.minPrice) sp.set('min', state.minPrice);
  if (state.maxPrice) sp.set('max', state.maxPrice);
  if (state.flashSaleOnly) sp.set('flash', '1');
  if (state.vatOnly) sp.set('vat', '1');
  if (state.sort && state.sort !== 'default') sp.set('sort', state.sort);
  const qs = sp.toString();
  return '/' + parts.join('/') + (qs ? `?${qs}` : '');
}

/** Đọc bộ lọc từ link mới (đường dẫn) hoặc link cũ (?q=…). */
function parseFilterLocation() {
  const sp = new URLSearchParams(window.location.search);
  const seg = window.location.pathname.split('/').filter(Boolean).map(x => { try { return decodeURIComponent(x); } catch (e) { return x; } });
  const fromPath = key => { const i = seg.indexOf(key); return i >= 0 && seg[i + 1] ? seg[i + 1] : ''; };
  let pathQ = fromPath('tim-kiem').replace(/-/g, ' ');
  const accented = document.querySelector('meta[name="besi:q"]')?.content || '';
  if (pathQ && accented && slugifyQuery(accented) === slugifyQuery(pathQ)) pathQ = accented;
  const pathBrand = fromPath('thuong-hieu');
  return {
    q: (pathQ || sp.get('q') || sp.get('search') || '').trim(),
    brand: (pathBrand ? pathBrand.replace(/-/g, ' ') : (sp.get('brand') || 'all')).trim(),
    category: fromPath('danh-muc') || sp.get('danh-muc') || sp.get('category') || 'all',
    min: (sp.get('min') || sp.get('minPrice') || '').trim(),
    max: (sp.get('max') || sp.get('maxPrice') || '').trim(),
    flash: sp.get('flash') === '1' || sp.get('flashSale') === '1',
    vat: sp.get('vat') === '1' || sp.get('has_vat') === '1' || sp.get('hasVat') === '1',
    sort: (sp.get('sort') || 'default').trim()
  };
}
window.parseFilterLocation = parseFilterLocation;
window.slugifyQuery = slugifyQuery;
window.buildFilterUrl = buildFilterUrl;

function syncFilterUrl({ push = false } = {}) {
  const targetUrl = buildFilterUrl();
  // Tiêu đề danh mục / thương hiệu dựng sẵn ở máy chủ chỉ đúng cho trang ban đầu: khách lọc sang trang khác thì gỡ
  const ssrHead = document.getElementById('ssrHead');
  if (ssrHead && targetUrl.split('?')[0] !== ssrHead.dataset.path) ssrHead.remove();
  const currentUrl = location.pathname + location.search;
  if (currentUrl !== targetUrl) {
    if (push) {
      history.pushState({ filter: true }, '', targetUrl);
    } else {
      history.replaceState({ filter: true }, '', targetUrl);
    }
  }
  updateShareButton();
}
window.syncFilterUrl = syncFilterUrl;

// "Bộ lọc nâng cao": 3 khối lọc (toàn sàn / ngành hàng / thông số) ẩn mặc định để sản phẩm hiện ngay
(() => {
  const btn = document.getElementById('advFilterBtn');
  const box = document.getElementById('advFilters');
  if (!btn || !box) return;
  const set = open => {
    document.body.classList.toggle('show-adv-filters', open);
    btn.setAttribute('aria-expanded', String(open));
    btn.classList.toggle('active', open);
  };
  btn.addEventListener('click', () => {
    const open = !document.body.classList.contains('show-adv-filters');
    set(open);
    // khung bọc dùng display:contents (không có hộp riêng) → cuộn tới khối lọc đầu tiên
    if (open) box.querySelector('section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  // Kết quả lọc nâng cao đang hiện (khách vừa dùng) → giữ khung mở
  new MutationObserver(() => {
    if (box.querySelector('[id$="Results"]:not([hidden])')) set(true);
  }).observe(box, { attributes: true, subtree: true, attributeFilter: ['hidden'] });
})();

// Bài SP dựng sẵn ở máy chủ (cho Google / AI): khách đóng popup SP là về trang danh sách → gỡ bài đó
(() => {
  const article = document.getElementById('ssrProduct');
  const modal = document.getElementById('productDetailModal');
  if (!article || !modal) return;
  let seenOpen = modal.classList.contains('open');
  new MutationObserver((_, obs) => {
    if (modal.classList.contains('open')) { seenOpen = true; return; }
    if (seenOpen) { article.remove(); obs.disconnect(); }
  }).observe(modal, { attributes: true, attributeFilter: ['class'] });
})();

function updateShareButton() {
  const btn = document.getElementById('shareFilterBtn');
  if (!btn) return;
  const hasFilter = Boolean(state.searchQuery || (state.currentBrand && state.currentBrand !== 'all') || (state.currentCategory && state.currentCategory !== 'all') || state.minPrice || state.maxPrice || state.flashSaleOnly || state.vatOnly);
  btn.classList.toggle('is-highlighted', hasFilter);
  if (state.searchQuery) {
    btn.setAttribute('title', `Sao chép link tìm kiếm "${state.searchQuery}" để gửi cho khách`);
  } else if (state.currentBrand && state.currentBrand !== 'all') {
    btn.setAttribute('title', `Sao chép link thương hiệu "${state.currentBrand}" để gửi cho khách`);
  } else {
    btn.setAttribute('title', 'Sao chép link danh sách này để gửi cho khách');
  }
}

async function copyFilterLink() {
  const fullUrl = new URL(buildFilterUrl(), window.location.origin).href;
  let copied = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(fullUrl);
      copied = true;
    }
  } catch (_) {}
  if (!copied) {
    const ta = document.createElement('textarea');
    ta.value = fullUrl;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { copied = document.execCommand('copy'); } catch (_) {}
    document.body.removeChild(ta);
  }

  const btn = document.getElementById('shareFilterBtn');
  if (btn) {
    const originalHtml = btn.innerHTML;
    btn.classList.add('copied');
    btn.innerHTML = '<i class="fa-solid fa-check"></i> <span>Đã chép link!</span>';
    setTimeout(() => {
      btn.classList.remove('copied');
      btn.innerHTML = originalHtml;
    }, 2500);
  }

  const queryDesc = state.searchQuery ? `"${state.searchQuery}"` : (state.currentBrand && state.currentBrand !== 'all' ? `thương hiệu ${state.currentBrand}` : 'danh sách sản phẩm');
  showToast(`Đã sao chép link ${queryDesc}! Bạn có thể dán vào Zalo/Messenger để gửi khách.`);

  if (navigator.share && window.matchMedia('(max-width: 768px)').matches) {
    try {
      await navigator.share({
        title: document.title,
        text: `Xem ${queryDesc} giá sỉ & lẻ tốt nhất trên BESI:`,
        url: fullUrl
      });
    } catch (_) {}
  }
}
window.copyFilterLink = copyFilterLink;
if (shareFilterBtn) {
  shareFilterBtn.addEventListener('click', copyFilterLink);
}

function applyFilterFromUrl({ initial = false, fetch = true, scroll = false } = {}) {
  const { q, brand, category: catRaw, min, max, flash, vat, sort } = parseFilterLocation();
  const catMatch = String(catRaw).match(/^(\d+)/);
  const catId = catMatch ? catMatch[1] : (catRaw === 'all' ? 'all' : catRaw);

  state.searchQuery = q;
  state.currentBrand = brand;
  state.currentCategory = catId;
  state.minPrice = min;
  state.maxPrice = max;
  state.flashSaleOnly = flash;
  state.vatOnly = Boolean(vat);
  state.sort = sort;
  state.currentPage = 1;
  if (typeof vatFilterPill !== 'undefined' && vatFilterPill) {
    vatFilterPill.classList.toggle('active', state.vatOnly);
    vatFilterPill.setAttribute('aria-pressed', state.vatOnly ? 'true' : 'false');
  }

  if (typeof searchInput !== 'undefined' && searchInput) {
    searchInput.value = q;
  }
  if (typeof searchClearBtn !== 'undefined' && searchClearBtn) {
    searchClearBtn.classList.toggle('hidden', q.length === 0);
  }
  if (typeof sortSelect !== 'undefined' && sortSelect) {
    if ([...sortSelect.options].some(o => o.value === sort)) {
      sortSelect.value = sort;
    } else {
      sortSelect.value = 'default';
    }
  }
  if (typeof pricePills !== 'undefined' && pricePills) {
    pricePills.forEach(pill => {
      const pMin = pill.getAttribute('data-min') || '';
      const pMax = pill.getAttribute('data-max') || '';
      const pFlash = pill.getAttribute('data-flash') === '1';
      let match = false;
      if (flash) match = pFlash;
      else if (min || max) match = !pFlash && pMin === min && pMax === max;
      else match = !pFlash && !pMin && !pMax;
      pill.classList.toggle('active', match);
    });
  }
  const brandContainer = document.getElementById('brandPills');
  if (brandContainer) {
    brandContainer.querySelectorAll('.brand-pill').forEach(btn => {
      const b = btn.getAttribute('data-brand') || '';
      const isAct = (brand === 'all' && b === 'all') || (brand.toLowerCase() === b.toLowerCase());
      btn.classList.toggle('active', isAct);
    });
  }
  const catContainer = document.getElementById('categoriesContainer');
  if (catContainer) {
    catContainer.querySelectorAll('.cat-btn').forEach(btn => {
      const bId = btn.getAttribute('data-id');
      btn.classList.toggle('active', String(bId) === String(catId));
    });
  }
  if (typeof catalogTitle !== 'undefined' && catalogTitle) {
    if (state.searchQuery) {
      catalogTitle.innerText = `Kết quả cho "${state.searchQuery}"`;
    } else if (state.currentBrand && state.currentBrand !== 'all') {
      catalogTitle.innerText = `Thương hiệu ${state.currentBrand} chính hãng`;
    } else if (state.flashSaleOnly) {
      catalogTitle.innerText = '⚡ Đang Flash Sale Giá Sỉ';
    } else if (state.maxPrice === '99000') {
      catalogTitle.innerText = '🔥 Xả Kho Đồng Giá Dưới 99K';
    } else if (state.currentCategory && state.currentCategory !== 'all') {
      const catObj = Array.isArray(state.categories) ? state.categories.find(c => String(c.id) === String(state.currentCategory)) : null;
      catalogTitle.innerText = catObj ? catObj.name : 'Tất Cả Sản Phẩm';
    } else if (state.vatOnly) {
      catalogTitle.innerText = '🧾 Sản phẩm có thể xuất VAT';
    } else {
      catalogTitle.innerText = 'Sản phẩm dành cho bạn';
    }
  }
  updateShareButton();
  if (fetch) {
    fetchProducts();
  }
  if (scroll) {
    const hasFilter = Boolean(q || brand !== 'all' || catId !== 'all' || min || max || flash || vat || sort !== 'default');
    if (hasFilter) {
      setTimeout(() => {
        const catalogEl = document.getElementById('catalog');
        if (catalogEl) catalogEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 350);
    }
  }
}
window.applyFilterFromUrl = applyFilterFromUrl;

window.addEventListener('popstate', (e) => {
  if (location.pathname.startsWith('/sp/') || location.hash.startsWith('#/sp/')) return;
  applyFilterFromUrl({ initial: false, fetch: true, scroll: false });
});

// Cart Drawer Handlers
openCartBtn.addEventListener('click', openCartDrawer);
closeCartBtn.addEventListener('click', closeCartDrawer);
cartBackdrop.addEventListener('click', closeCartDrawer);
checkoutBtn.addEventListener('click', openCheckoutModal);

// Init
loadProvinces();
loadCart();
updateCartUI();
renderRecentViewed();
renderForYouSection();
loadStoreVoucherShelf();
initPersistenceRetargeting();
fetchCategories();
loadBrands();
applyFilterFromUrl({ initial: true, fetch: true, scroll: Boolean(location.search) || /^\/(danh-muc|thuong-hieu|tim-kiem)\//.test(location.pathname) });
refreshCartPrices();
openFromHash();


// ============================ TRA CỨU ĐƠN HÀNG ============================
const ORDERS_KEY = 'hm_my_orders';
const trackModal = document.getElementById('trackModal');
const trackResult = document.getElementById('trackResult');

function myOrders() {
  try { return JSON.parse(localStorage.getItem(ORDERS_KEY) || '[]'); } catch (e) { return []; }
}
function rememberOrder(id, phone) {
  try {
    const list = [{ id, phone, at: new Date().toISOString() }, ...myOrders().filter(o => o.id !== id)].slice(0, 10);
    localStorage.setItem(ORDERS_KEY, JSON.stringify(list));
  } catch (e) {}
}

const STATUS_VI = {
  PENDING_PAYMENT: ['Chờ thanh toán', '#f59e0b'],
  CONFIRMED: ['Đã xác nhận – thanh toán khi nhận hàng', '#10b981'],
  PAYMENT_REPORTED: ['Đã báo chuyển khoản – chờ cửa hàng xác nhận', '#f59e0b'],
  PAID: ['Đã thanh toán – chờ xuất kho', '#10b981'],
  PROCESSING: ['Đang xử lý tại kho', '#38bdf8'],
  COMPLETED: ['Hoàn tất', '#10b981'],
  CANCELLED: ['Đã huỷ', '#ef4444']
};

function openTrackModal(prefill) {
  const recent = myOrders();
  document.getElementById('trackRecent').innerHTML = recent.length
    ? `<div style="font-size:12px; color:#94a3b8; margin-bottom:6px;">Đơn bạn đã đặt trên máy này:</div>${recent.map(o => `<button type="button" class="variant-chip" onclick="trackOrder('${esc(o.id)}', '${esc(o.phone)}')">${esc(o.id)}</button>`).join(' ')}`
    : '';
  trackResult.innerHTML = '';
  if (prefill) {
    document.getElementById('trackOrderId').value = prefill.id;
    document.getElementById('trackPhone').value = prefill.phone;
  }
  trackModal.classList.add('open');
}

async function trackOrder(id, phone) {
  document.getElementById('trackOrderId').value = id;
  document.getElementById('trackPhone').value = phone;
  trackResult.innerHTML = '<p style="text-align:center; color:#94a3b8;"><i class="fa-solid fa-spinner fa-spin"></i> Đang tra cứu...</p>';
  try {
    const json = await (await fetch(`/api/orders/${encodeURIComponent(id.trim().toUpperCase())}/track?phone=${encodeURIComponent(phone)}`)).json();
    if (!json.success) throw new Error(json.error);
    const o = json.data;
    let [label, color] = STATUS_VI[o.status] || [o.status, '#94a3b8'];
    const isCodDeposit = o.payment_method === 'COD' && Number(o.deposit_amount) > 0;
    if (isCodDeposit) {
      if (o.status === 'PENDING_PAYMENT') label = `Chờ chuyển cọc ${o.deposit_percent || 5}%`;
      else if (o.status === 'PAYMENT_REPORTED') label = `Đã báo chuyển cọc ${o.deposit_percent || 5}% – chờ xác nhận`;
      else if (o.status === 'CONFIRMED') label = `Đã nhận cọc ${o.deposit_percent || 5}% – chờ xuất kho`;
    }
    const codRem = o.cod_amount != null ? Number(o.cod_amount) : Math.max(0, (Number(o.total_amount) || 0) - (Number(o.deposit_amount) || 0));
    trackResult.innerHTML = `
      <div class="track-card">
        <div class="flex-between"><strong>Đơn #${esc(o.id)}</strong><span style="color:${color}; font-weight:700;">${esc(label)}</span></div>
        <div class="track-timeline">${o.timeline.map(t => `<div><span>${new Date(t.at).toLocaleString('vi-VN')}</span> ${esc(t.label)}</div>`).join('')}</div>
        <div class="track-items">${o.items.map(i => `<div class="flex-between"><span>${esc(i.name)}${i.variant_name ? ` <em>[${esc(i.variant_name)}]</em>` : ''} × ${i.quantity}</span><span>${formatPrice(i.price * i.quantity)}</span></div>`).join('')}</div>
        <div class="flex-between"><span>Tạm tính</span><span>${formatPrice(o.subtotal)}</span></div>
        ${Number(o.voucher_discount) > 0 ? `<div class="flex-between" style="color:#059669;"><span>Voucher (${esc(o.voucher_code || '')})</span><span>-${formatPrice(o.voucher_discount)}</span></div>` : ''}
        <div class="flex-between"><span>Phí vận chuyển</span><span>${o.shipping_fee ? formatPrice(o.shipping_fee) : 'Miễn phí'}</span></div>
        <div class="flex-between"><span>Tổng</span><strong class="price-highlight">${formatPrice(o.total_amount)}</strong></div>
        ${isCodDeposit ? `<div class="flex-between" style="font-size:13px;"><span>Thanh toán trước (${o.deposit_percent || 5}%${Number(o.shipping_fee) > 0 ? ' + ship' : ''})</span><strong>${formatPrice(o.deposit_amount)}</strong></div>
        <div class="flex-between" style="font-size:13px;"><span>Thanh toán khi nhận hàng</span><strong>${formatPrice(codRem)}</strong></div>` : ''}
        <div style="font-size:12px; color:#94a3b8; margin-top:6px;">Giao tới: ${esc(o.address || '')}${o.customer?.ward_name ? `, ${esc(o.customer.ward_name)}` : ''}${o.customer?.province ? `, ${esc(o.customer.province)}` : ''}</div>
        <div style="font-size:12px; color:#94a3b8;">Thanh toán: ${o.payment_method === 'COD' ? (isCodDeposit ? `COD (trả trước ${o.deposit_percent || 5}%${Number(o.shipping_fee) > 0 ? ' + phí ship' : ''}, thu hộ ${formatPrice(codRem)})` : 'khi nhận hàng (COD)') : 'chuyển khoản'}</div>
        ${deliveryBlock(o)}
        ${o.shipping_ref_code ? shipmentBlock(o) : ''}
        ${o.review_url ? `<a class="btn-review-order" href="${esc(o.review_url)}"><i class="fa-solid fa-star"></i> Đánh giá sản phẩm trong đơn</a>` : ''}
        <div style="margin-top:10px; padding-top:10px; border-top:1px dashed rgba(148,163,184,0.2); display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;"><span style="font-size:12px; color:#94a3b8;">Nhận mã vận đơn & hành trình tự động qua Zalo:</span><button type="button" class="btn-ghost" style="font-size:12px; padding:6px 10px; color:#38bdf8; border-color:rgba(56,189,248,0.35);" onclick="openZaloBotForOrder('${esc(o.id)}')"><i class="fa-solid fa-bell"></i> Kết nối Zalo Bot (#${esc(o.id)})</button></div>
        <div style="margin-top:6px; display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;"><span style="font-size:12px; color:#94a3b8;">Cần hỗ trợ xử lý đơn hàng:</span><a class="btn-ghost" style="font-size:12px; padding:6px 10px;" href="https://zalo.me/0769888839" target="_blank" rel="noopener"><i class="fa-solid fa-headset"></i> Zalo hỗ trợ: 0769888839</a></div>
        ${o.status === 'PENDING_PAYMENT' && o.payment ? `<button type="button" class="btn-primary-block" style="margin-top:12px;" onclick="resumePayment('${esc(o.id)}')"><i class="fa-solid fa-qrcode"></i> ${isCodDeposit ? 'Mở Mã QR Để Chuyển Cọc 5%' : 'Mở Mã QR Để Thanh Toán'}</button>` : ''}
      </div>`;
    state.trackedOrder = o;
  } catch (e) {
    trackResult.innerHTML = `<p style="text-align:center; color:#ef4444;">${esc(e.message)}</p>`;
  }
}

// Hãng vận chuyển: không hãng nào cho mở thẳng kết quả theo mã (Viettel Post có captcha) → sao chép mã + mở trang tra cứu
const CARRIERS = {
  S: { name: 'SPX Express', url: 'https://spx.vn/' },
  V: { name: 'Viettel Post', url: 'https://viettelpost.com.vn/tra-cuu-hanh-trinh-don/' }
};
/** Ngày giao: số thật của hãng vận chuyển khi đã có hành trình, trước đó là ước tính lúc đặt. */
function deliveryBlock(o) {
  if (o.status === 'COMPLETED' || o.status === 'CANCELLED') return '';
  const t = o.tracking;
  if (t && (t.expected_delivery || t.status)) {
    return `<div class="delivery-eta-box">
      ${t.expected_delivery ? `<div><i class="fa-solid fa-calendar-check"></i> Hãng vận chuyển dự kiến giao: <strong>${esc(t.expected_delivery)}</strong></div>` : ''}
      ${t.status ? `<div><i class="fa-solid fa-location-dot"></i> ${esc(t.status)}${t.location ? ` – ${esc(t.location)}` : ''}${t.updated_at ? ` <small>(${new Date(t.updated_at).toLocaleString('vi-VN')})</small>` : ''}</div>` : ''}
    </div>`;
  }
  return o.delivery_eta ? `<div class="delivery-eta-box"><div><i class="fa-solid fa-truck-fast"></i> ${esc(o.delivery_eta)}</div></div>` : '';
}

function shipmentBlock(o) {
  const c = CARRIERS[o.shipping_carrier] || (/^SPX/i.test(o.shipping_ref_code) ? CARRIERS.S : null);
  const code = String(o.shipping_ref_code).split(',')[0].trim();
  return `<div class="shipment-box">
    <div><i class="fa-solid fa-truck-fast"></i> ${c ? esc(c.name) : 'Đơn vị vận chuyển'} · Mã vận đơn <strong>${esc(o.shipping_ref_code)}</strong></div>
    <div class="shipment-actions">
      <button type="button" class="btn-ghost" onclick="copyShipCode('${esc(code)}')"><i class="fa-regular fa-copy"></i> Sao chép mã</button>
      ${c ? `<a class="btn-ghost" href="${c.url}" target="_blank" rel="noopener" onclick="copyShipCode('${esc(code)}', true)"><i class="fa-solid fa-arrow-up-right-from-square"></i> Tra cứu trên ${esc(c.name)}</a>` : ''}
    </div>
    ${c ? `<small>Mở trang tra cứu rồi dán mã vận đơn (đã tự sao chép).</small>` : ''}
  </div>`;
}
function copyShipCode(code, silent) {
  navigator.clipboard?.writeText(code).then(() => { if (!silent) showToast('Đã sao chép mã vận đơn'); }).catch(() => { if (!silent) uiPrompt('Mã vận đơn:', { value: code, readOnly: true }); });
}

function resumePayment(orderId) {
  const o = state.trackedOrder;
  if (!o || o.id !== orderId) return;
  trackModal.classList.remove('open');
  state.activeOrder = orderId;
  state.activeOrderKey = o.access_key || '';
  state.activeOrderMeta = o;
  openRealtimeQrModal();
  socket.emit('join-order', { orderId, key: state.activeOrderKey });
  const remaining = Math.max(60, Math.round((new Date(o.created_at).getTime() + (o.payment.expires_in_seconds || 1800) * 1000 - Date.now()) / 1000));
  showQr({
    orderId,
    qr: { ...o.payment, expires_in_seconds: remaining },
    payment_method: o.payment_method,
    total_amount: o.total_amount,
    deposit_percent: o.deposit_percent,
    deposit_amount: o.deposit_amount,
    cod_amount: o.cod_amount
  });
}

document.getElementById('openTrackBtn').addEventListener('click', e => {
  e.preventDefault();
  openTrackModal();
});
document.getElementById('closeTrackBtn').addEventListener('click', () => trackModal.classList.remove('open'));
document.getElementById('trackForm').addEventListener('submit', e => {
  e.preventDefault();
  trackOrder(document.getElementById('trackOrderId').value, document.getElementById('trackPhone').value);
});
// Link tra cứu shop gửi khách: /?tra-cuu=HMxxxxxxxx → mở sẵn ô tra cứu, khách chỉ cần nhập SĐT
document.addEventListener('DOMContentLoaded', () => {
  const code = new URLSearchParams(location.search).get('tra-cuu');
  if (code === null) return;
  // /?tra-cuu=1 (link "Theo dõi đơn" ở trang Liên hệ / chính sách): mở ô tra cứu trống
  if (!/^HM[0-9A-F]{8}$/i.test(code)) { openTrackModal(); return; }
  const saved = myOrders().find(o => o.id === code.toUpperCase());
  openTrackModal({ id: code.toUpperCase(), phone: saved?.phone || '' });
  if (saved?.phone) trackOrder(code.toUpperCase(), saved.phone);
  else setTimeout(() => document.getElementById('trackPhone')?.focus(), 50);
});

function openZaloBotForOrder(orderId) {
  navigator.clipboard?.writeText(orderId).catch(() => {});
  showToast('Đã sao chép mã <strong>' + esc(orderId) + '</strong> – hãy dán gửi vào Zalo Bot!');
  window.open('https://zalo.me/bot.JiCLwQrK', '_blank', 'noopener');
}

// --- Off-site Ad Pixels & On-Site Persistence Retargeting ---
const BesiPixel = {
  track(event, data = {}) {
    try {
      const val = Number(data.value ?? data.price) || 0;
      if (typeof window.fbq === 'function') {
        const fbMap = { ViewContent: 'ViewContent', AddToCart: 'AddToCart', InitiateCheckout: 'InitiateCheckout', Purchase: 'Purchase', Search: 'Search' };
        const ev = fbMap[event];
        if (ev) {
          window.fbq('track', ev, {
            content_ids: data.id ? [`BESI-${data.id}`] : undefined,
            content_type: 'product',
            content_name: data.name || undefined,
            search_string: data.search || undefined,
            num_items: data.num_items || undefined,
            value: val > 0 ? val : undefined,
            currency: 'VND'
          });
        }
      }
      if (typeof window.ttq?.track === 'function') {
        const ttMap = { ViewContent: 'ViewContent', AddToCart: 'AddToCart', InitiateCheckout: 'InitiateCheckout', Purchase: 'CompletePayment', Search: 'Search' };
        const ev = ttMap[event];
        if (ev) {
          window.ttq.track(ev, {
            content_id: data.id ? `BESI-${data.id}` : undefined,
            content_name: data.name || undefined,
            query: data.search || undefined,
            value: val > 0 ? val : undefined,
            currency: 'VND'
          });
        }
      }
      if (typeof window.gtag === 'function') {
        const gaMap = { ViewContent: 'view_item', AddToCart: 'add_to_cart', InitiateCheckout: 'begin_checkout', Purchase: 'purchase', Search: 'search' };
        const pageTypeMap = { ViewContent: 'product', AddToCart: 'cart', InitiateCheckout: 'cart', Purchase: 'purchase', Search: 'searchresults' };
        const ev = gaMap[event];
        if (ev) {
          window.gtag('event', ev, {
            transaction_id: data.orderId || undefined,
            search_term: data.search || undefined,
            value: val > 0 ? val : undefined,
            currency: 'VND',
            ecomm_prodid: data.id ? `BESI-${data.id}` : undefined,
            ecomm_pagetype: pageTypeMap[event] || undefined,
            ecomm_totalvalue: val > 0 ? val : undefined
          });
        }
        if (event === 'Purchase' && window.__BESI_ADS_CONV__ && val > 0) {
          window.gtag('event', 'conversion', {
            send_to: window.__BESI_ADS_CONV__,
            value: val,
            currency: 'VND',
            transaction_id: data.orderId || ''
          });
        }
      }
    } catch (e) {}
  }
};
window.BesiPixel = BesiPixel;

function updateCartRecoveryBar(totalCount, totalAmount, totalSavings) {
  const bar = document.getElementById('besiCartRecoveryBar');
  if (!bar) return;
  let closed = false;
  try { closed = sessionStorage.getItem('hm_rec_bar_closed') === '1'; } catch (e) {}
  const modalOpen = Boolean(
    cartDrawer?.classList.contains('open') ||
    checkoutModal?.classList.contains('open') ||
    document.getElementById('qrModal')?.classList.contains('open')
  );
  if (closed || modalOpen || !(totalCount > 0) || !state.cart.length) {
    bar.hidden = true;
    return;
  }
  const first = state.cart[0];
  const thumb = document.getElementById('crbThumb');
  const head = document.getElementById('crbHeadline');
  const sub = document.getElementById('crbSubline');
  if (thumb && first?.image) thumb.src = first.image;
  const savedVoucher = typeof getSavedVoucherCode === 'function' ? getSavedVoucherCode() : '';
  if (head) {
    head.innerText = `Bạn còn ${totalCount} SP trong giỏ · ${formatPrice(totalAmount)}`;
  }
  if (sub) {
    const dep = calcCodDeposit(totalAmount);
    const parts = [`Cọc chỉ ${codDepositPct()}% (~${formatPrice(dep)})`];
    if (totalSavings > 0) parts.push(`đã rẻ hơn ${formatPrice(totalSavings)}`);
    if (savedVoucher) parts.push(`sẵn mã ${savedVoucher}`);
    sub.innerText = parts.join(' · ');
  }
  bar.hidden = false;
}

let detailViewsWithoutAction = 0;
function maybeNudgeDetailBounce() {
  detailViewsWithoutAction++;
  if (detailViewsWithoutAction < 2) return;
  try {
    if (sessionStorage.getItem('hm_detail_nudge') === '1') return;
    sessionStorage.setItem('hm_detail_nudge', '1');
  } catch (e) {}
  showToast('Mẹo: Đơn BESI xuất thẳng từ kho — <strong>cọc trước chỉ 5%</strong>, đồng kiểm đúng mẫu mới trả 95%!');
}

async function openExitRecoveryModal() {
  const modal = document.getElementById('besiExitModal');
  if (!modal) return;
  const anyOpen = [productDetailModal, checkoutModal, cartDrawer, document.getElementById('qrModal'), document.getElementById('trackModal')]
    .some(el => el && el.classList.contains('open'));
  if (anyOpen) return;

  const hasCart = state.cart.length > 0;
  const recent = typeof loadRecentViewed === 'function' ? loadRecentViewed() : [];
  if (!hasCart && !recent.length) return;

  try {
    if (sessionStorage.getItem('hm_exit_shown') === '1') return;
    sessionStorage.setItem('hm_exit_shown', '1');
  } catch (e) {}

  const titleEl = document.getElementById('erTitle');
  const subEl = document.getElementById('erSubtitle');
  const listEl = document.getElementById('erItemsList');
  const vBox = document.getElementById('erVoucherBox');
  const primBtn = document.getElementById('erPrimaryBtn');

  if (hasCart) {
    const amt = state.cart.reduce((s, i) => s + i.price * i.quantity, 0);
    const dep = calcCodDeposit(amt);
    if (titleEl) titleEl.innerText = `Khoan đi! Bạn còn ${state.cart.length} món trong giỏ chưa chốt`;
    if (subEl) subEl.innerText = `Tổng ${formatPrice(amt)} — chỉ cần cọc trước ${codDepositPct()}% (~${formatPrice(dep)}) để giữ hàng xuất kho ngay, mở kiểm tra chuẩn mới trả 95%.`;
    if (listEl) {
      listEl.innerHTML = state.cart.slice(0, 4).map(i => `
        <div class="er-item">
          <img src="${esc(i.image)}" alt="">
          <div class="er-item-info">
            <div class="er-item-name">${esc(i.name)}${i.variant_name ? ` (${esc(i.variant_name)})` : ''}</div>
            <div class="er-item-meta">${formatPrice(i.price)} × ${i.quantity}</div>
          </div>
        </div>`).join('');
    }
    if (primBtn) {
      primBtn.innerHTML = '<i class="fa-solid fa-bolt"></i> Hoàn tất đặt hàng ngay';
      primBtn.onclick = () => { modal.classList.remove('open'); openCheckoutModal(); };
    }
  } else {
    const top = typeof BesiTracker !== 'undefined' ? BesiTracker.getTopInterest() : null;
    if (titleEl) titleEl.innerText = top ? `Bạn vừa xem ${top.label} — Muốn giữ mẫu nào trước?` : 'Đừng quên các sản phẩm bạn vừa xem tại BESI!';
    if (subEl) subEl.innerText = 'Giá bán thẳng từ tổng kho, hỗ trợ cọc chỉ 5% giữ hàng và hoàn cọc 100% trong ngày nếu hết hàng hay sai mô tả.';
    if (listEl) {
      listEl.innerHTML = recent.slice(0, 3).map(r => `
        <div class="er-item">
          <img src="${esc(r.image)}" alt="">
          <div class="er-item-info">
            <div class="er-item-name">${esc(r.name)}</div>
            <div class="er-item-meta">${formatPrice(r.price)}</div>
          </div>
          <button type="button" class="rv-buy" onclick="document.getElementById('besiExitModal').classList.remove('open'); buyNowInstant(${Number(r.id)})">Mua ngay</button>
        </div>`).join('');
    }
    if (primBtn) {
      primBtn.innerHTML = `<i class="fa-solid fa-bag-shopping"></i> Xem lại "${esc(recent[0].name.slice(0, 20))}…"`;
      primBtn.onclick = () => { modal.classList.remove('open'); openProductDetail(Number(recent[0].id)); };
    }
  }

  if (vBox) {
    vBox.hidden = true;
    try {
      const vr = await (await fetch('/api/vouchers/public')).json();
      const firstV = vr.success && Array.isArray(vr.data) && vr.data[0];
      if (firstV) {
        vBox.hidden = false;
        vBox.innerHTML = `<span><i class="fa-solid fa-ticket"></i> Có sẵn mã <strong>${esc(firstV.code)}</strong>: ${esc(firstV.title || '')}</span><button type="button" class="svs-save-btn" id="erApplyVoucherBtn">Lưu &amp; Dùng ngay</button>`;
        document.getElementById('erApplyVoucherBtn')?.addEventListener('click', () => {
          saveVoucherChoice(firstV.code);
          modal.classList.remove('open');
          if (state.cart.length > 0) openCheckoutModal();
          else showToast(`Đã lưu mã <strong>${esc(firstV.code)}</strong> — tự áp dụng khi đặt hàng!`);
        });
      }
    } catch (e) {}
  }
  modal.classList.add('open');
}

function initPersistenceRetargeting() {
  document.getElementById('crbSummaryBtn')?.addEventListener('click', () => {
    if (state.cart.length > 0) openCheckoutModal();
  });
  document.getElementById('crbCheckoutBtn')?.addEventListener('click', () => {
    if (state.cart.length > 0) openCheckoutModal();
  });
  document.getElementById('crbCloseBtn')?.addEventListener('click', () => {
    try { sessionStorage.setItem('hm_rec_bar_closed', '1'); } catch (e) {}
    const bar = document.getElementById('besiCartRecoveryBar');
    if (bar) bar.hidden = true;
  });
  const exitModal = document.getElementById('besiExitModal');
  document.getElementById('closeExitModalBtn')?.addEventListener('click', () => exitModal?.classList.remove('open'));
  document.getElementById('erStayBtn')?.addEventListener('click', () => exitModal?.classList.remove('open'));
  closeCheckoutBtn?.addEventListener('click', updateCartUI);
  cancelCheckoutBtn?.addEventListener('click', updateCartUI);

  let baseDocTitle = document.title;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      baseDocTitle = document.title;
      const cnt = state.cart.reduce((s, i) => s + i.quantity, 0);
      if (cnt > 0) {
        document.title = `(${cnt}) Hoàn tất đơn ${STORE_BRAND} — Cọc chỉ 5%!`;
      }
    } else if (baseDocTitle) {
      document.title = baseDocTitle;
    }
  });

  const bootAt = Date.now();
  document.addEventListener('mouseleave', e => {
    if (e.clientY <= 4 && Date.now() - bootAt >= 8000) {
      openExitRecoveryModal();
    }
  });
}
