# Tự bổ sung video Facebook từ R2

Phạm vi: video TikTok Ngành Kinh tế số – NTTU đã được chủ kênh duyệt, đăng bằng Meta API lên Page 817593604765443 lúc 20:00 giờ Việt Nam. Không dùng Buffer để đăng Facebook. Các tệp biên nhận Buffer cũ chỉ là bằng chứng video/caption đã duyệt trên đúng kênh TikTok nguồn.

Workflow `facebook-nttu-reels.yml` chạy 09:15 mỗi ngày, giữ tối đa bảy buổi tối trong cửa sổ bảy ngày trên Facebook. GitHub có thể khởi chạy trễ; khi video đã lên lịch thành công, Facebook thực hiện xuất bản theo giờ đã nhận. Chạy thủ công mặc định chỉ kiểm tra (`audit_only=true`); chọn false để bổ sung lịch. `PRODUCTION_REELS_ENABLED=false` dừng bổ sung, không thu hồi các bài Facebook đã nhận lịch.

Nguồn là `facebook-nttu-approved.json` trong bucket `nttu-tiktok-approved-assets`. Danh mục chứa URL R2, SHA-256, caption và dấu duyệt. Chỉ có MP4 trong bucket chưa đủ để được đăng. Sau mỗi lô NTTU mới đã duyệt và tải R2 xác minh xong, chạy tại workspace có biên nhận nguồn:

```
node scripts/run-clean.mjs script scripts/nttu-reels-registry.mjs --preview
node scripts/run-clean.mjs script scripts/nttu-reels-registry.mjs --publish
```

Lệnh publish cập nhật chỉ mục trên R2 và đọc lại đối chiếu SHA-256. Không gọi Buffer, không đăng Facebook. Đã bỏ kiểm tra quota bắt buộc theo chỉ đạo 23/11; không mua gói hoặc credit.

Sổ bền vững là issue `[Operations] NTTU Facebook Reels ledger` trên repository. Không xóa/chỉnh sửa thủ công. Mỗi lần tải được ghi trước khi gọi Meta. Trạng thái chưa rõ chặn gửi tiếp; đối soát bằng GET trước khi xử lý, không xóa entry để chạy lại. Đồng thời đọc bài đã đăng và bài lên lịch trên Page, chống trùng theo caption và SHA-256; lịch sử 20 video cũ được giữ để không tải lại.

Video phải có URL đúng bucket NTTU, byte/hash đúng biên nhận, caption đúng bản duyệt. Video được tải trong bộ nhớ rồi gửi binary đến Meta; không tạo MP4 local. Còn không quá ba video chưa lên lịch sẽ gửi Telegram, phân biệt tồn kho chưa dùng và video đang chờ đăng. Nhắc tối đa một lần cho mỗi mức low/empty của mỗi danh mục; lỗi nhắc tối đa một lần/ngày. Trạng thái Telegram chưa rõ không tự gửi lại. Hết video hợp lệ thì dừng, không lặp video cũ.

Tham chiếu: https://developers.facebook.com/docs/graph-api/reference/page/video_reels/ và https://developers.facebook.com/docs/graph-api/reference/page/scheduled_posts/ . Giữ lịch bài WordPress 08:00 nguyên trạng.
