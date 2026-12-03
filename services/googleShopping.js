'use strict';

const { maskMediaUrl } = require('./catalogImage');
const { stripSupplierText } = require('./security');
const seoPages = require('./seoPages');
const shipping = require('./shipping');

const KNOWN_BRANDS = [
  'Ulanzi', 'Baseus', 'Hoco', 'Anker', 'Remax', 'Xiaomi', 'Earldom', 'Borofone', 'Yesido',
  'Wiwu', 'WK Design', 'Ugreen', 'Orico', 'Vention', 'K&F Concept', 'Telesin', 'KingMa',
  'Boya', 'Rode', 'Saramonic', 'Godox', 'SmallRig', 'Lock&Lock', 'Sunhouse', 'Philips',
  'Samsung', 'Apple', 'Oppo', 'Sony', 'JBL', 'Logitech', 'Dell', 'Lenovo', 'TP-Link',
  'Ezviz', 'Imou', 'Pisen', 'Energizer', 'Kingston', 'SanDisk', 'Kemei', 'Enchen',
  'Deerma', 'Bear', 'Mijia', 'Comet', 'Midea', 'Aukey', 'ZMI', 'Cuktech', 'Bavin',
  'Veger', 'Proda', 'Kaku', 'Nillkin', 'Xundd', 'Spigen', 'K&F', 'PULUZ', 'Zhiyun', 'DJI'
];

const RESTRICTED_RE = /người lớn|phòng the|bao cao su|gel bôi trơn|đồ chơi tình dục|sex\s*toy|âm đạo giả|dương vật giả|thuốc lá|thuốc lào|vape|pod\s*system|tinh dầu\s*pod|vũ khí|dao găm|súng/i;
const PROMO_SPAM_RE = /(?:\b(?:free\s*ship|giảm\s*sốc|siêu\s*sale|xả\s*kho|giá\s*rẻ\s*nhất|mua\s*ngay|hot\s*deal|flash\s*sale)\b|[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}])/giu;

const xmlEsc = s => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&apos;');

function detectBrand(product) {
  const explicit = stripSupplierText(String(product?.brand || '')).trim();
  if (explicit && explicit.length >= 2 && explicit.toLowerCase() !== 'khác' && explicit.toLowerCase() !== 'no brand') {
    return explicit.toLowerCase() === 'ulanzi' ? 'Ulanzi' : explicit;
  }
  const name = String(product?.name || '');
  for (const b of KNOWN_BRANDS) {
    const escaped = b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(name)) {
      return b;
    }
  }
  return '';
}

function cleanShoppingTitle(rawTitle, variantName = '') {
  let t = stripSupplierText(String(rawTitle || ''))
    .replace(PROMO_SPAM_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (variantName) {
    const v = stripSupplierText(String(variantName || '')).trim();
    if (v && !t.toLowerCase().includes(v.toLowerCase())) {
      t = `${t} - ${v}`;
    }
  }
  if (t.length <= 150) return t;
  return t.slice(0, 147).replace(/\s+\S*$/, '') + '...';
}

function cleanShoppingDesc(product, detailHtml = '', copySummary = '') {
  const plain = seoPages.plainText(detailHtml || '');
  const title = cleanShoppingTitle(product?.name || '');
  const parts = [];
  if (copySummary) parts.push(stripSupplierText(copySummary).trim());
  if (plain) parts.push(stripSupplierText(plain));
  if (!parts.length) {
    parts.push(`${title}. Mua lẻ từ 1 sản phẩm giá tốt trực tiếp từ tổng kho BESI, giao hàng toàn quốc, kiểm tra hàng trước khi thanh toán.`);
  }
  const w = product?.warranty ? `Bảo hành: ${stripSupplierText(product.warranty)}.` : '';
  const policy = `${w} Đổi trả trong 7 ngày nếu lỗi nhà sản xuất hoặc giao sai mẫu.`.trim();
  const full = `${parts.join(' ')} ${policy}`.replace(/\s+/g, ' ').trim();
  return full.slice(0, 4800);
}

function isRestrictedProduct(product, categoryName = '') {
  return RESTRICTED_RE.test(String(product?.name || '')) || RESTRICTED_RE.test(String(categoryName || ''));
}

function validShoppingImage(url) {
  const masked = maskMediaUrl(url || '');
  if (!masked || /\.svg(?:$|\?)/i.test(masked) || masked.startsWith('data:')) return '';
  return masked;
}

function shippingFeeForItem(price, shippingCfg) {
  const sh = shipping.normalizeShipping(shippingCfg || {});
  if (!sh.enabled) return 0;
  if (sh.freeShipThreshold > 0 && Number(price) >= sh.freeShipThreshold) return 0;
  const maxRegion = Math.max(sh.fees.north, sh.fees.central, sh.fees.south);
  return maxRegion + (sh.mode === 'live' ? sh.liveExtra : 0);
}

function normalizeFeedSettings(raw = {}) {
  return {
    includeOutOfStock: Boolean(raw.includeOutOfStock),
    excludeRestricted: raw.excludeRestricted !== false,
    minPrice: Math.max(0, Math.round(Number(raw.minPrice) || 0)),
    limit: Math.min(20000, Math.max(100, Math.round(Number(raw.limit) || 10000)))
  };
}

function priceBucketLabel(price) {
  const n = Number(price) || 0;
  if (n < 99000) return 'duoi-99k';
  if (n <= 300000) return '99k-300k';
  return 'tren-300k';
}

function buildFeedItems({ products = [], categories = [], detailsMap = new Map(), copyMap = {}, base = 'https://besi.com.vn', config = {}, options = {} }) {
  const opts = normalizeFeedSettings({ ...(config.googleShopping || {}), ...options });
  const catById = new Map((categories || []).map(c => [Number(c.id), c]));
  const shippingCfg = config.shipping || {};
  const cleanBase = String(base || 'https://besi.com.vn').replace(/\/+$/, '');

  const stats = {
    totalCatalog: products.length,
    exportedProducts: 0,
    exportedItems: 0,
    skippedOutOfStock: 0,
    skippedNoImage: 0,
    skippedRestricted: 0,
    skippedLowPrice: 0,
    withBrand: 0
  };

  const items = [];
  for (const p of products) {
    if (!p || p.removed_from_dropbuy) continue;
    if (!opts.includeOutOfStock && p.in_stock === false) { stats.skippedOutOfStock++; continue; }
    const price = Math.round(Number(p.price) || 0);
    if (!(price > 0) || price < opts.minPrice) { stats.skippedLowPrice++; continue; }

    const cat = catById.get(Number(p.category_id));
    const catName = cat ? stripSupplierText(cat.name) : stripSupplierText(p.category_name || '');
    if (opts.excludeRestricted && isRestrictedProduct(p, catName)) {
      stats.skippedRestricted++;
      continue;
    }

    const detail = detailsMap instanceof Map ? detailsMap.get(Number(p.id)) : null;
    const galleryRaw = [p.image_hd, p.image, ...(detail?.gallery || []), ...(p.gallery || [])]
      .map(g => (typeof g === 'string' ? g : g && g.url))
      .map(validShoppingImage)
      .filter(Boolean);
    const uniqueImgs = [...new Set(galleryRaw)].slice(0, 6);
    if (!uniqueImgs.length) { stats.skippedNoImage++; continue; }

    const brand = detectBrand(p);
    if (brand) stats.withBrand++;

    const parentCat = cat && cat.parent_id ? catById.get(Number(cat.parent_id)) : null;
    const productType = [parentCat ? stripSupplierText(parentCat.name) : '', catName].filter(Boolean).join(' > ') || 'Sản phẩm BESI';
    const copyEntry = copyMap && copyMap[String(p.id)];
    const desc = cleanShoppingDesc(p, detail?.description || '', copyEntry?.status === 'published' ? copyEntry.summary : '');
    const basePath = `${cleanBase}${seoPages.productPath(p)}`;
    const custom0 = p.is_flash_sale ? 'Flash Sale' : price < 99000 ? 'Dưới 99K' : (Number(p.discount_percent) >= 20 ? 'Giảm từ 20%' : 'Phổ thông');
    const gtin = /^\d{8,14}$/.test(String(p.gtin || p.barcode || '')) ? String(p.gtin || p.barcode) : '';

    const variants = Array.isArray(p.variants) && p.variants.length > 1
      ? p.variants.filter(v => v && Number(v.price) > 0 && (opts.includeOutOfStock || v.in_stock !== false))
      : [];
    const hasPriceVariants = variants.length > 1 && new Set(variants.map(v => Math.round(Number(v.price)))).size > 1;

    stats.exportedProducts++;
    if (hasPriceVariants) {
      for (const v of variants.slice(0, 20)) {
        const vPrice = Math.round(Number(v.price));
        const vOrig = Math.round(Number(v.original_price) || 0);
        const hasSale = vOrig > vPrice && Math.round((1 - vPrice / vOrig) * 100) <= 70 && Math.round((1 - vPrice / vOrig) * 100) >= 5;
        const vImg = validShoppingImage(v.image) || uniqueImgs[0];
        items.push({
          id: `BESI-${p.id}-V${v.id}`,
          item_group_id: `BESI-${p.id}`,
          title: cleanShoppingTitle(p.name, v.name),
          description: desc,
          link: `${basePath}?variant=${encodeURIComponent(v.id)}`,
          image_link: cleanBase + vImg,
          additional_image_links: uniqueImgs.filter(u => u !== vImg).slice(0, 5).map(u => cleanBase + u),
          availability: v.in_stock === false || p.in_stock === false ? 'out_of_stock' : 'in_stock',
          price: hasSale ? vOrig : vPrice,
          sale_price: hasSale ? vPrice : null,
          brand,
          gtin,
          mpn: p.sku ? String(p.sku) : '',
          condition: 'new',
          product_type: productType,
          shipping_price: shippingFeeForItem(vPrice, shippingCfg),
          weight_gram: Number(v.weight_gram || p.weight_gram) || 0,
          custom_label_0: custom0,
          custom_label_1: catName.slice(0, 100),
          custom_label_2: priceBucketLabel(vPrice)
        });
        stats.exportedItems++;
        if (items.length >= opts.limit) break;
      }
    } else {
      const orig = Math.round(Number(p.original_price) || 0);
      const disc = orig > price ? Math.round((1 - price / orig) * 100) : 0;
      const hasSale = orig > price && disc >= 5 && disc <= 70;
      items.push({
        id: `BESI-${p.id}`,
        item_group_id: '',
        title: cleanShoppingTitle(p.name),
        description: desc,
        link: basePath,
        image_link: cleanBase + uniqueImgs[0],
        additional_image_links: uniqueImgs.slice(1, 6).map(u => cleanBase + u),
        availability: p.in_stock === false ? 'out_of_stock' : 'in_stock',
        price: hasSale ? orig : price,
        sale_price: hasSale ? price : null,
        brand,
        gtin,
        mpn: p.sku ? String(p.sku) : '',
        condition: 'new',
        product_type: productType,
        shipping_price: shippingFeeForItem(price, shippingCfg),
        weight_gram: Number(p.weight_gram) || 0,
        custom_label_0: custom0,
        custom_label_1: catName.slice(0, 100),
        custom_label_2: priceBucketLabel(price)
      });
      stats.exportedItems++;
    }
    if (items.length >= opts.limit) break;
  }

  return { items, stats, settings: opts };
}

function renderFeedXml({ items = [], base = 'https://besi.com.vn', storeName = 'BESI' }) {
  const cleanBase = String(base || 'https://besi.com.vn').replace(/\/+$/, '');
  const xmlItems = items.map(it => {
    const lines = [
      `      <g:id>${xmlEsc(it.id)}</g:id>`,
      it.item_group_id ? `      <g:item_group_id>${xmlEsc(it.item_group_id)}</g:item_group_id>` : '',
      `      <g:title>${xmlEsc(it.title)}</g:title>`,
      `      <g:description>${xmlEsc(it.description)}</g:description>`,
      `      <g:link>${xmlEsc(it.link)}</g:link>`,
      `      <g:image_link>${xmlEsc(it.image_link)}</g:image_link>`,
      ...(it.additional_image_links || []).map(u => `      <g:additional_image_link>${xmlEsc(u)}</g:additional_image_link>`),
      `      <g:availability>${it.availability}</g:availability>`,
      `      <g:price>${it.price} VND</g:price>`,
      it.sale_price ? `      <g:sale_price>${it.sale_price} VND</g:sale_price>` : '',
      `      <g:condition>${it.condition || 'new'}</g:condition>`,
      it.brand ? `      <g:brand>${xmlEsc(it.brand)}</g:brand>` : '',
      it.gtin ? `      <g:gtin>${xmlEsc(it.gtin)}</g:gtin>` : '',
      it.mpn && it.brand ? `      <g:mpn>${xmlEsc(it.mpn)}</g:mpn>` : '',
      (!it.gtin && !it.brand) ? `      <g:identifier_exists>no</g:identifier_exists>` : '',
      `      <g:product_type>${xmlEsc(it.product_type)}</g:product_type>`,
      `      <g:shipping>\n        <g:country>VN</g:country>\n        <g:service>Giao hàng tiêu chuẩn</g:service>\n        <g:price>${Math.max(0, Math.round(Number(it.shipping_price) || 0))} VND</g:price>\n      </g:shipping>`,
      it.weight_gram > 0 ? `      <g:shipping_weight>${Math.round(it.weight_gram)} g</g:shipping_weight>` : '',
      it.custom_label_0 ? `      <g:custom_label_0>${xmlEsc(it.custom_label_0)}</g:custom_label_0>` : '',
      it.custom_label_1 ? `      <g:custom_label_1>${xmlEsc(it.custom_label_1)}</g:custom_label_1>` : '',
      it.custom_label_2 ? `      <g:custom_label_2>${xmlEsc(it.custom_label_2)}</g:custom_label_2>` : ''
    ].filter(Boolean);
    return `    <item>\n${lines.join('\n')}\n    </item>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">\n  <channel>\n    <title>${xmlEsc(storeName)} - Google Shopping Product Feed</title>\n    <link>${xmlEsc(cleanBase)}/</link>\n    <description>Danh mục sản phẩm chính thức từ ${xmlEsc(storeName)} cho Google Merchant Center</description>\n${xmlItems}\n  </channel>\n</rss>\n`;
}

function gmcReadinessChecklist({ config = {}, storeInfo = {}, stats = {} }) {
  const t = config.tracking || {};
  const hasAddress = Boolean(String(storeInfo.address || '').trim());
  const hasContact = Boolean(String(storeInfo.hotline || storeInfo.zalo || '').trim() && String(storeInfo.email || '').trim());
  const hasLegal = Boolean(String(storeInfo.legalName || '').trim());
  const hasVerify = Boolean(String(t.googleSiteVerification || '').trim());
  const hasGoogleTag = Boolean(String(t.ga4Id || '').trim());
  const hasConv = Boolean(String(t.googleAdsConvLabel || '').trim());

  return [
    { key: 'feed', ok: (stats.exportedItems || 0) > 0, label: 'Feed XML Google Shopping sẵn sàng', detail: `${(stats.exportedItems || 0).toLocaleString('vi-VN')} mục sản phẩm hợp lệ` },
    { key: 'verify', ok: hasVerify, label: 'Mã xác minh miền (google-site-verification)', detail: hasVerify ? 'Đã gắn vào thẻ <head> trang chủ' : 'Chưa nhập mã xác minh từ Google Merchant Center' },
    { key: 'contact', ok: hasContact, label: 'Đủ SĐT/Zalo & Email trên trang Liên hệ / Schema', detail: hasContact ? 'Đã có SĐT/Zalo và Email công khai' : 'Nên điền đủ Hotline/Zalo và Email ở Thông tin cửa hàng để tránh lỗi GMC' },
    { key: 'address', ok: hasAddress, label: 'Địa chỉ cửa hàng / kho rõ ràng', detail: hasAddress ? storeInfo.address : 'Nên điền địa chỉ kinh doanh thực tế để GMC duyệt độ tin cậy' },
    { key: 'legal', ok: hasLegal, label: 'Tên doanh nghiệp / Hộ kinh doanh', detail: hasLegal ? storeInfo.legalName : 'Khuyến nghị điền để đồng nhất với tài khoản Google Merchant Center' },
    { key: 'ads_tag', ok: hasGoogleTag && hasConv, label: 'Thẻ Google Ads / Conversion Tracking', detail: hasGoogleTag ? `${t.ga4Id}${hasConv ? ` (${t.googleAdsConvLabel})` : ' · Chưa nhập nhãn chuyển đổi đơn'}` : 'Dán AW-XXXX hoặc G-XXXX để đo ROAS & bám đuổi động' }
  ];
}

module.exports = {
  KNOWN_BRANDS,
  detectBrand,
  cleanShoppingTitle,
  cleanShoppingDesc,
  isRestrictedProduct,
  shippingFeeForItem,
  normalizeFeedSettings,
  buildFeedItems,
  renderFeedXml,
  gmcReadinessChecklist
};
