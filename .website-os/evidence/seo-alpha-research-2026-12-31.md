# Nghiên cứu SEO / AEO / GEO – besi.com.vn (2026-12-31)

**Lane:** research-only theo `Website_OS_SEO_Alpha_Research_Gate_v1.0.0`. Mọi đề xuất là giả thuyết cần 2 người duyệt độc lập + chủ site phê duyệt trước khi lên production. Tệp này không phải bằng chứng xếp hạng.

## 1. Bootstrap & gate
| Mục | Giá trị |
|---|---|
| Central | `capquangfptminhlh/seo-web@main` → commit `6d0b7c7c4d8458746f552704ce8d6fe517d9c847` (manifest v1.4.0) |
| observed_at | 2026-12-31T02:23:49Z |
| Mandatory read order | 14/14 tệp đã đọc + `alpha-engine/lab/README.md`, `engine/policy.yml` |
| SEO Alpha verifier | **PASS** (`verify-seo-alpha-contract.py --project-root .`; Windows cần `PYTHONUTF8=1`) |
| Website OS engine `--gate auto` | **FAIL** – thiếu toàn bộ artifact K0 / D-Pre / D0 cho site đang chạy → **không được tuyên bố Website OS PASS** |
| Google Search Status | **January 2027 core update đang diễn ra** (từ 2026-12-16) → đóng băng thay đổi on-page/link/sitemap tuỳ ý; chỉ sửa lỗi thực tế/kỹ thuật có người duyệt |
| GSC 90 ngày | **UNKNOWN** – không có quyền; `<head>` không có `google-site-verification` |
| CWV field (CrUX) | **UNKNOWN** – PSI API hết quota; lab Lighthouse mobile: LCP 6,6s / CLS 0,002 / TBT 380ms |

Chi tiết số đo: `seo-alpha-baseline-2026-12-31.yml`. Sổ thí nghiệm: `seo-experiment-registry.yml`.

## 2. Những gì site đã làm đúng (giữ nguyên)
- SSR thật cho trang chủ, danh mục, thương hiệu, tìm kiếm, sản phẩm, 8 trang thông tin; 1 H1/trang; ảnh đều có alt; lazy-load.
- Canonical tự trỏ, `rel=prev/next` cho phân trang, `?page=N` có title/H1 riêng; trang lọc/tìm kiếm `noindex,follow`; tham số tracking bỏ qua.
- JSON-LD: Organization + MerchantReturnPolicy + WebSite(SearchAction) + ItemList (chủ), CollectionPage + BreadcrumbList + ItemList (danh mục), Product + Offer(priceValidUntil, shippingDetails, hasMerchantReturnPolicy) + BreadcrumbList (SP), FAQPage 12 câu, AboutPage/ContactPage.
- Không bịa aggregateRating khi chưa có đánh giá; không bịa brand.
- robots.txt gọn, chặn đúng; sitemap index + chia tệp 5.000; `lastmod` SP theo `updated_at` thật.
- 404 thật có danh mục gợi ý; http→https, www→non-www 301; Brotli; TTFB ~250–350 ms.
- `/llms.txt` có nội dung chính sách + danh mục (GEO).
- Admin đã có ô Google site verification, GA4/Pixel, Merchant Center feed.

## 3. Phát hiện (xếp theo mức độ)
| ID | Mức | Phát hiện | Phân loại | Hành động |
|---|---|---|---|---|
| 001 | Sự thật | Trang chủ/tìm kiếm nói **16.441** SP; Giới thiệu/FAQ/llms nói **10.331** (số đang bán). Hai con số mâu thuẫn cho cùng thực thể. | OFFICIAL | **Đã code** (nhánh này): `publicProductCount()` dùng số đang bán cho cả 3 route |
| 002 | Sự thật | `llms.txt` ghi "**0 thương hiệu**" + mục Thương hiệu rỗng; FAQ "và 0 thương hiệu" | OFFICIAL (sửa lỗi) | **Đã code**: ẩn khi brands = 0 |
| 003 | Kỹ thuật | `Product.image` chỉ 1 ảnh dù trang có thư viện (gallery không truyền vào JSON-LD) | OFFICIAL | **Đã code**: gộp ảnh đại diện + gallery ≤ 6 |
| 004 | Kỹ thuật | `sitemap.xml` index luôn `lastmod = hôm nay` → tín hiệu tươi mới giả | OFFICIAL | **Đã code**: lastmod = max `updated_at` thật, không có thì bỏ thẻ |
| 005 | On-page | Meta description danh mục là câu mẫu chung | WEAK_EXPERIMENT | PROPOSED – **đóng băng** tới hết core update + 7 ngày, cần baseline GSC |
| 006 | Đo lường | Không có baseline GSC; property chưa rõ xác minh | OFFICIAL | Owner xác minh GSC + export API 90 ngày (date,query,page) → lưu ngoài git |
| 007 | Dữ liệu | **0 SP có brand** → Product.brand trống, trang thương hiệu noindex, GEO yếu về thực thể hãng | OFFICIAL/WEAK | HOLD_EVIDENCE – nạp brand từ feed/duyệt tay, không suy diễn |
| 008 | Hiệu năng | Lab mobile LCP 6,6s: `bundle.css` 65 KB + Google Fonts CSS chặn render ~2,7s; DOM 2.755; TTL tĩnh 4 giờ | OFFICIAL | PROPOSED – self-host font + critical CSS + cache dài; cần Approved Demo Lock (so ảnh trước/sau) |
| 009 | GEO | Chưa đo brand mention / URL citation trên AI | OFFICIAL (đo) | 30 prompt BESI: `ai-citation-prompts-besi.md`, chạy hằng tháng |
| 010 | Thực thể | Organization thiếu legalName/MST/địa chỉ/hotline (admin chưa nhập); Liên hệ thiếu thông tin pháp lý | OFFICIAL | Owner nhập trong Admin → Thông tin cửa hàng; không cần code |

## 4. Những gì KHÔNG làm trong lần này (và vì sao)
- Không đổi title/H1/nội dung/liên kết nội bộ/chỉ thị index nào: core update đang chạy + chưa có baseline → vi phạm gate.
- Không tạo trang mới, bài viết, trang local hay programmatic: K0 chưa PASS (`HOLD — KEYWORD INTELLIGENCE GATE NOT PASSED — DO NOT SCALE CONTENT`).
- Không bịa search volume/KD/CPC/vị trí; không bịa brand, rating, dateModified.
- Không chạy image generation hay đổi giao diện (D0 chưa PASS).
- Không push thẳng `main`: quy định SEO production approval trong AGENTS.md đứng trên rule auto-push; thay đổi nằm ở nhánh `seo/alpha-research-2026-12-31` + PR nháp để 2 người duyệt.

## 5. Việc chủ site cần làm để mở khoá bước tiếp
1. Xác minh Search Console cho `https://besi.com.vn` (dán mã vào Admin → Pixel & Xác minh, hoặc DNS) và cấp export 90 ngày (API, cột `date,query,page,clicks,impressions,position`).
2. Nhập thông tin pháp nhân/hotline/địa chỉ trong Admin (010).
3. Duyệt PR nháp (001–004): 2 reviewer + owner. Deploy sau khi core update kết thúc + 7 ngày trừ khi coi 001/002 là sửa sự thật khẩn.
4. Quyết định có làm K0 cho site đang chạy không (bộ artifact keyword-universe, url-ownership, cannibalization…): đây là dự án riêng, điều kiện để mọi mở rộng nội dung sau này.
5. Chạy PSI tại pagespeed.web.dev lấy CrUX thật cho 008.

## 6. Tuyên bố hoàn thành (theo §13 AGENTS.md central)
- Bootstrap: PASS. SEO Alpha read: PASS. Engine: FAIL (K0/D-Pre/D0 thiếu) → HOLD cho mọi claim Website OS.
- Keyword universe / P0-P1 cluster / URL ownership / cannibalization: **UNKNOWN – chưa làm K0**.
- Trang launch / ảnh / mobile verification: không áp dụng (site đang chạy, không phải launch).
- Metrics UNKNOWN: GSC toàn bộ, CrUX, indexed URLs, chuyển đổi, AI impressions.
- Thay đổi code: 4 sửa lỗi thực tế/kỹ thuật, có test, chưa deploy, chờ duyệt.
