# Gộp trang Nhân sự

**Vì sao:** `/admin`, `/hr`, `/profile` cùng quản lý một người nhưng mỗi trang giữ một mảnh, tạo người ở hai nơi và ngày sinh bị lệch.

**Các hướng đã cân nhắc**
- Gộp màn hình, giữ hai bảng `User` và `EmployeeRecord` (đã chọn): hết trùng lặp, không đổi schema.
- Chỉ vá dữ liệu, giữ ba trang: ít rủi ro nhưng vẫn rời rạc.
- Gộp hai bảng: phải chuyển dữ liệu production và làm lộ CCCD vào mọi truy vấn `User`.

**Thiết kế**
- `/hr`: danh sách mọi người, kể cả tài khoản đã khóa. Admin có thêm mục Phòng ban.
- `/hr/[id]`: Hồ sơ, Tài khoản (chỉ Admin), Tổ chức, Nghỉ phép. Người phụ trách nhân sự chỉ xem Tổ chức và Nghỉ phép.
- Một nút Thêm nhân sự tạo tài khoản kèm hồ sơ. Chỉ Admin chọn được vai trò, kiểm tra ở server.
- `/admin` chỉ còn cài đặt hệ thống. Đường dẫn tab cũ chuyển hướng sang `/hr`.
- `/profile` hiện hồ sơ nhân sự chỉ đọc, CCCD được che.
- `EmployeeRecord.fullName` là họ tên giấy tờ, `User.name` là tên hiển thị.
- Có ngày sinh trong hồ sơ thì sinh nhật luôn lấy theo hồ sơ.

**Không làm:** đổi schema, sửa hàng loạt ngày sinh đang lệch trên production, quy định thời hạn lưu hồ sơ người đã nghỉ.
