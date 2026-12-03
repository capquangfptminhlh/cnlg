const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const gs = require('../services/googleShopping');
const seo = require('../services/seo');
const seoPages = require('../services/seoPages');

const read = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('Google Shopping builds valid RSS 2.0 XML feed, filters restricted/invalid items, and handles variants', () => {
  const categories = [
    { id: 10, name: 'Phụ kiện điện thoại', parent_id: null },
    { id: 11, name: 'Cáp sạc nhanh', parent_id: 10 },
    { id: 99, name: 'Đồ chơi người lớn', parent_id: null }
  ];
  const products = [
    {
      id: 1001,
      name: '🔥 Cáp sạc nhanh Baseus 100W Type-C GIẢM SỐC',
      price: 89000,
      original_price: 129000,
      discount_percent: 31,
      in_stock: true,
      category_id: 11,
      image: '/cdn/md/cap-baseus.jpg',
      warranty: '12 tháng'
    },
    {
      id: 1002,
      name: 'Tai nghe Bluetooth không dây',
      price: 150000,
      in_stock: true,
      category_id: 10,
      image: '/cdn/md/tai-nghe.jpg',
      variants: [
        { id: 11, name: 'Đen', price: 150000, in_stock: true, image: '/cdn/md/den.jpg' },
        { id: 12, name: 'Trắng', price: 165000, in_stock: true, image: '/cdn/md/trang.jpg' }
      ]
    },
    {
      id: 1003,
      name: 'Gel bôi trơn Durex',
      price: 120000,
      in_stock: true,
      category_id: 99,
      image: '/cdn/md/gel.jpg'
    },
    {
      id: 1004,
      name: 'Sản phẩm thiếu ảnh',
      price: 90000,
      in_stock: true,
      category_id: 10,
      image: '/besi-logo.svg'
    },
    {
      id: 1005,
      name: 'Hàng hết kho',
      price: 90000,
      in_stock: false,
      category_id: 10,
      image: '/cdn/md/oos.jpg'
    }
  ];

  const { items, stats } = gs.buildFeedItems({
    products,
    categories,
    base: 'https://besi.com.vn',
    config: { shipping: { enabled: true, fees: { north: 25000, central: 35000, south: 30000 }, freeShipThreshold: 500000 } }
  });

  // 1001 (1) + 1002 (2 price-differing variants) = 3 items; 1003 restricted, 1004 svg/no-image, 1005 oos
  assert.equal(stats.exportedProducts, 2);
  assert.equal(stats.exportedItems, 3);
  assert.equal(stats.skippedRestricted, 1);
  assert.equal(stats.skippedNoImage, 1);
  assert.equal(stats.skippedOutOfStock, 1);

  assert.equal(items[0].brand, 'Baseus');
  assert.doesNotMatch(items[0].title, /🔥|GIẢM SỐC/);
  assert.equal(items[0].price, 129000);
  assert.equal(items[0].sale_price, 89000);
  assert.equal(items[0].shipping_price, 35000);

  assert.equal(items[1].item_group_id, 'BESI-1002');
  assert.match(items[1].link, /\?variant=11$/);
  assert.equal(items[2].price, 165000);

  const xml = gs.renderFeedXml({ items, base: 'https://besi.com.vn', storeName: 'BESI' });
  assert.match(xml, /<rss version="2\.0" xmlns:g="http:\/\/base\.google\.com\/ns\/1\.0">/);
  assert.match(xml, /<g:id>BESI-1001<\/g:id>/);
  assert.match(xml, /<g:brand>Baseus<\/g:brand>/);
  assert.match(xml, /<g:identifier_exists>no<\/g:identifier_exists>/);
  assert.match(xml, /<g:price>129000 VND<\/g:price>/);
  assert.match(xml, /<g:sale_price>89000 VND<\/g:sale_price>/);
});

test('Product landing page ?variant= schema, OfferShippingDetails, verification meta, and Admin/Server hooks work', () => {
  const base = 'https://besi.com.vn';
  const prod = {
    id: 1002,
    slug: 'tai-nghe',
    name: 'Tai nghe Bluetooth',
    price: 150000,
    in_stock: true,
    variants: [
      { id: 11, name: 'Đen', price: 150000, in_stock: true },
      { id: 12, name: 'Trắng', price: 165000, in_stock: true }
    ]
  };
  const ldVar = seoPages.productLd(base, prod, {
    shippingFee: 35000,
    selectedVariant: prod.variants[1]
  });
  assert.equal(ldVar.offers['@type'], 'Offer');
  assert.equal(ldVar.offers.price, 165000);
  assert.equal(ldVar.offers.shippingDetails['@type'], 'OfferShippingDetails');
  assert.equal(ldVar.offers.shippingDetails.shippingRate.value, 35000);

  const req = { get: () => 'besi.com.vn', protocol: 'https', originalUrl: '/', query: {}, socket: { remoteAddress: '127.0.0.1' } };
  const html = seo.renderHomePage(req, {
    tracking: {
      googleSiteVerification: 'abcXYZ_1234567890',
      ga4Id: 'AW-123456789',
      googleAdsConvLabel: 'AW-123456789/BuyConvLabel1'
    }
  }, 100, {});
  assert.match(html, /<meta name="google-site-verification" content="abcXYZ_1234567890">/);
  assert.match(html, /window\.__BESI_ADS_CONV__='AW-123456789\/BuyConvLabel1'/);

  const prodHtml = seo.renderProductPage(req, prod, null, {}, {});
  assert.match(prodHtml, /<meta property="product:price:amount" content="150000">/);

  assert.match(read('server.js'), /\/feeds\/google-shopping\.xml/);
  assert.match(read('server.js'), /\/api\/admin\/google-shopping/);
  assert.match(read('public/admin.html'), /data-module="google-shopping"/);
  assert.match(read('public/admin.js'), /loadGoogleShopping/);
});
