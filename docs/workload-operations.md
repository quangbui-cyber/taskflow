# Vận hành Workload

## Kiểm tra worker cục bộ

Chạy trong worktree tích hợp `C:/Users/ADMIN/.codex/worktrees/phase18/taskflow-workload-integration` từ CRM pin `ef4bd176159f3def35f81643f7fd733c886a4e92`. Dùng cấu hình test cô lập đã có. CLI kiểm tra URL PostgreSQL loopback và `current_database()` trước khi xử lý.

```powershell
node --env-file=.codex-tmp/workload-test.env --import tsx scripts/workload/test-db.mts verify
node --env-file=.codex-tmp/workload-test.env --import tsx scripts/workload/worker.mts
```

Bật `WORKLOAD_ENABLED` cho bàn giao. Thêm `WORKLOAD_PLANNING_ENABLED` và bootstrap COMPLETE cho revision. CLI chạy một lượt mặc định. Khi cần theo dõi, truyền `--poll-ms 1000` đến `--poll-ms 60000` và dừng tiến trình do mình mở. `--test-clock` nhận ngày giờ ISO có múi giờ cho fixture, chỉ qua CLI đã kiểm DB.

## Cron và xử lý hàng đợi

Cron dùng GET hoặc POST rỗng tại `/api/cron/workload-handovers` với Bearer `CRON_SECRET`. Ngày nghiệp vụ lấy từ đồng hồ server theo giờ Việt Nam. Lịch gọi production còn chờ bước phát hành.

- Kiểm mã HTTP và số `applied`, `needsReview`, `deferred`. Đối chiếu hàng đợi với `HandoverIntent` ở PLANNED và `TaskPlanRevision` ở APPROVED_FUTURE đã đến ngày hiệu lực.
- Lượt xử lý có giới hạn. Chạy tiếp nếu còn bản ghi đến hạn. Retry hoặc hai lượt giao nhau dùng khóa, CAS và audit để giữ một lần cập nhật cho mỗi intent hoặc revision.
- Rà quyền người duyệt trên Workload và Task gốc, người nhận, chủ nguồn, phiên bản, mốc và kỳ khóa khi gặp NEEDS_REVIEW. Xác nhận lại theo quy trình sau khi xử lý nguyên nhân. Kiểm lịch sử APPLIED và audit trước khi quyết định.
- Dùng audit `HANDOVER_APPLIED`, `HANDOVER_NEEDS_REVIEW`, `REVISION_ACTIVATED` và `REVISION_NEEDS_REVIEW` để đối chiếu kết quả DB. Worker chỉ ghi DB.

## Khôi phục và nghiệm thu

- Đặt `WORKLOAD_PLANNING_ENABLED=false` để trở về hai tab Stage A và dừng kích hoạt revision. Nếu cần dừng cả bàn giao đã lên lịch, dừng tiến trình gọi worker hoặc tắt `WORKLOAD_ENABLED` theo quy trình phát hành. Quyết định của lịch đã áp dụng có audit và lịch sử theo ngày.
- Khi draft còn pending do stale hoặc mất quyền nguồn, kiểm tra lại Task và dự án hiện tại rồi tạo preview mới. Chỉ người có quyền hiện hành ở nguồn và khác tác giả đề xuất được xác nhận phần tương ứng.
- Kỳ đã khóa giữ số liệu lịch sử. Việc mở lại kỳ cần quyền Admin, lý do và audit. Chạy tính toán lại theo ngày hiệu lực sau khi rà nguồn và phiên bản.
- Admin nhập trọng số, sức chứa và mẫu chính thức trong Cấu hình khi chuẩn bị triển khai. Giá trị để trống biểu thị thiếu dữ liệu. Giá trị 0 là một cấu hình có chủ ý.
- Báo cáo kỹ thuật local ở `18-VERIFICATION.md` trong thư mục lập kế hoạch Phase 18. Cổng browser và Stage A dùng DB cô lập. Nghiệm thu UI tích hợp và phát hành production có trạng thái riêng trong báo cáo.
