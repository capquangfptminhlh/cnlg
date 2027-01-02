'use strict';
/**
 * Quét nền DropBuy: MẶC ĐỊNH TẮT (DropBuy giới hạn số sản phẩm lấy mỗi giờ và phạt khi vượt).
 * Chỉ bật (DROPBUY_BACKGROUND_SYNC=1) khi DropBuy đã đồng ý và cho biết mức giới hạn.
 * Khi tắt: không quét danh sách / giá sỉ / tồn kho, mở trang SP chỉ dùng dữ liệu đã lưu;
 * lúc khách bấm Đặt hàng vẫn kiểm tra trực tiếp đúng các SP trong đơn.
 */
const OFF_MESSAGE = 'Quét kho DropBuy đang tắt để tránh bị DropBuy phạt. Chỉ kiểm tra sản phẩm khi khách đặt đơn.';
const enabled = () => process.env.DROPBUY_BACKGROUND_SYNC === '1';
module.exports = { enabled, OFF_MESSAGE };
