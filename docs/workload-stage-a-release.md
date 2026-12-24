# Cổng kỹ thuật Workload Stage A

Stage A đưa Gantt, Kanban, Tổng quan và Lịch dự án vào cùng luồng dữ liệu TaskFlow. Mốc sự kiện, template, phụ thuộc và lịch kế hoạch lưu trên PostgreSQL. Số task đang mở theo người/ngày là số lượng đầu việc. Công suất, định mức và engine thuộc Stage B.

## Cấu hình

| Biến | Giá trị khi kiểm Stage A |
| --- | --- |
| `WORKLOAD_ENABLED` | `true` |
| `WORKLOAD_PLANNING_ENABLED` | `false` |
| `WORKLOAD_DATA_SOURCE` | `db` |

Hai migration Stage A là `20261118100000_workload_timeline` và `20261118101000_workload_milestone_constraints`. Cổng kiểm tra trạng thái migration và các cột, constraint, khóa ngoại trên DB test. `npm run build:app` sinh Prisma Client và build ứng dụng local.

Đặt `WORKLOAD_ENABLED=false` để tắt Điều phối và trở về luồng Kanban trước Stage A. Các bản ghi lịch được giữ lại để bật lại sau.

## Kiểm chứng

Chạy từ worktree tích hợp với URL test trong `.codex-tmp/workload-test.env`. Runner kiểm protocol, loopback, tên DB và `current_database()` trước khi chạy. Browser dùng Playwright và Chromium trên máy chạy kiểm thử. Có thể đặt `WORKLOAD_PLAYWRIGHT_MODULE` cho đường dẫn module Playwright và `WORKLOAD_CHROMIUM_EXECUTABLE` cho Chromium đã cài.

```powershell
node --env-file=.codex-tmp/workload-test.env --import tsx scripts/workload/verify-stage-a.mts --scope preflight
node --env-file=.codex-tmp/workload-test.env --import tsx scripts/workload/verify-stage-a.mts --scope full
```

`preflight` kiểm các unit đã hoàn tất đến wl-10 và nhóm hồi quy Stage A. `full` thêm Unit11. Mỗi lần chạy lưu log, fingerprint DB trước/sau, hash mã nguồn, ảnh và báo cáo JSON trong `.codex-tmp/stage-a/<scope>/`. Các thao tác kiểm dùng PostgreSQL `taskflow_crm_test_workload_isolated`.

## Bộ ca để chạy lại ở wl-40

- Tạo việc nhanh, cột chưa lên kế hoạch, cùng Task ID khi chuyển Gantt/Kanban, kéo lịch nhiều ngày, hạn cam kết và xếp nhóm lại sau CAS stale.
- FS/SS/FF/SF, lead/lag, các phiên bản lịch làm việc, ngày nghỉ, cycle và ràng buộc mốc cố định. Lưu kế hoạch giữ nguyên ngày của việc tiếp theo.
- Template private/shared và quyền owner/Admin, preview không ghi, offset qua ngày nghỉ, áp dữ liệu một lần với cùng requestId, huỷ giao dịch khi thất bại và tính độc lập của bản sao dự án.
- Tổng quan, bộ lọc và số Task theo ngày, dự án thiếu lịch, D-n/D-day/D+n và vạch sự kiện độc lập với thanh thực hiện.
- Admin, thành viên dự án, người ngoài, AD thiếu quyền dự án và người dùng CRM bị giới hạn. Kiểm 1280/390 px, bàn phím, link nguồn và phản hồi 404 khi tắt cờ.

Nghiệm thu người dùng bản tích hợp đang chờ xem. Bản kiểm chứng chạy local.

## Kết quả ngày 13/12/2026

Cổng kỹ thuật đạt 101 ca và 0 skip. Fingerprint 31 bảng trùng khớp, hai bài browser đạt ở 1280 và 390 px.

- Detached HEAD ef4bd176159f3def35f81643f7fd733c886a4e92
- UI pin 543ecdb50799cafd51931c342288eb7e51f8dfa3
- SHA-256 snapshot tại lúc chạy full 7dfabe934df1613edde0e9a2803090cb5ce9653e272b22bf078c7b402450d592
- Báo cáo, log build, log browser và 7 ảnh ở .codex-tmp/stage-a/full

## Regression trong Phase 18

Ngày 13/12/2026, cổng đầy đủ chạy lại trên worktree tích hợp với planning=false. Prisma status, TypeScript, ESLint, app build, timeline Chromium và portfolio Chromium đạt, với 101 test và 0 skip. Fingerprint DB cô lập khớp sau khi dọn fixture.

Bản ghi replay nằm ở `.codex-tmp/wl40-stage-a/report.json`. Hồ sơ `18-STAGE-A-VERIFICATION.md` giữ kết quả và pin UI của wl-11. Nghiệm thu ứng dụng tích hợp và phát hành production được theo dõi trong `18-VERIFICATION.md`.
