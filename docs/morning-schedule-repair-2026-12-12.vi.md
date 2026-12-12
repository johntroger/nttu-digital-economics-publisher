# Sửa lịch 08:00 ngày 12/12/2026

Đối soát trước sửa: lượt cuối có publication trong D1 là 07/12. Các ngày 08–11 bị chặn do `production_publisher_config.connection_hash` còn trỏ đến token cũ; kiểm tra trước đó chỉ xác minh GitHub với Worker management nên bỏ sót dấu kết nối trong database. Lượt 12/12 dọn một job held cũ, trả `expired`, dispatches=0 nhưng workflow báo thành công rồi đồng bộ nguồn. Không có bằng chứng POST hoặc trạng thái unknown trong các job held này.

Bản sửa giữ giờ 08:00 và mọi quyền gửi/nội dung/chống trùng:

- Trước chu kỳ đăng, đối chiếu dấu token GitHub với Worker management hiện tại. Nếu D1 còn dấu cũ, xác minh Meta bằng GET cho đúng app/Page rồi cập nhật có CAS revision/generation trong một giao dịch. Không thay token hoặc App Secret. Không rebind khi có intent, unknown, retry_wait, pause, bảo trì hoặc active job chưa hết lease. Chỉ hủy held đã hết lease, tries=0, không có attempt nào.
- Sau khi server dọn job cũ, gọi claim lại có giới hạn ngay trong lượt hiện tại. Không coi expired còn tồn tại là hoàn tất đăng bài; giữ phục hồi requested/unknown bằng GET và không cấp lại POST.
- Monitor so sánh cả dấu kết nối D1 với token đã xác minh, thay vì chỉ GitHub/Worker.
- Đọc WordPress thử lại có giới hạn khi timeout/502/503/504/429; không thử lại lỗi quyền, dữ liệu vượt giới hạn, hoặc POST Facebook.

Input `connection_only=true` của workflow production-runner chỉ xác minh/cập nhật dấu kết nối, không claim, đăng Facebook, gửi Telegram hoặc đồng bộ hàng chờ. Không kết hợp với các mode single_test/wordpress_test/wordpress_sync_only. Dùng mode này để nghiệm thu thay token mà không thay giờ đăng.

Ảnh nguồn hiện vẫn phải PNG 1080×1080 theo đường nhập ảnh đã được nghiệm thu. Các bài mới có WebP/JPEG/ảnh ngang bị bỏ qua và ghi rõ lý do; không hạ guard ảnh hoặc thay ảnh gốc trong bản sửa này. Hàng chờ trước sửa còn sáu bài PNG hợp lệ từ 13–18/12. Muốn nhận banner WebP mới cần luồng chuyển đổi/kiểm chứng ảnh tương thích Meta riêng; Meta Page Photos hiện liệt kê JPEG/BMP/PNG/GIF/TIFF, không liệt kê WebP: https://developers.facebook.com/docs/graph-api/reference/page/photos/ . Không đổi định dạng ảnh website chỉ để né ràng buộc của publisher.

Biên nhận và snapshot trước sửa: `tmp/morning-incident-20261212/`. Giữ backup thật, nguồn và lịch sử đăng. Không chạy bù nhiều ngày hoặc kéo dài cửa sổ của permit quá hạn khi chưa có yêu cầu riêng của chủ dự án.
