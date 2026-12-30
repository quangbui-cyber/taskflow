# TaskFlow CRM - hướng dẫn build cho Admin

Tài liệu này dành cho người build và deploy nhánh `codex/phase17-crm`. Hướng dẫn chung của app nằm ở [README.md](README.md), các bước deploy đầy đủ (Vercel, Neon, Google) nằm ở [DEPLOY.md](DEPLOY.md). File này chỉ ghi phần riêng của CRM.

## 1. Tóm tắt

- Nhánh: `codex/phase17-crm`
- CRM là khu vực Khách hàng (`/crm`): khách, cơ hội, điểm chạm, review thứ Hai, chiến dịch chăm sóc, nhắc việc.
- CRM tắt mặc định. Chỉ bật khi đặt `CRM_ENABLED=true`. Khi tắt, mọi trang `/crm` trả 404 và phần còn lại của app chạy như cũ.
- Khi bật, Admin luôn thấy CRM. Người khác chỉ thấy khi được Admin thêm vào danh sách "Người dùng CRM" trong `/admin`.
- Schema có 4 migration CRM mới (`20261110100000_crm_foundation` đến `20261114100000_crm_care_campaign`). Không xoá hay đổi bảng cũ.

## 2. Yêu cầu

- Node.js 24 (đã kiểm với v24.14.0), npm
- PostgreSQL 16 trở lên (local hoặc Neon)
- Vercel cho bản online (region `sin1`, xem `vercel.json`)

## 3. Chạy trên máy cá nhân

```bash
git checkout codex/phase17-crm
cp .env.example .env        # điền DATABASE_URL, SESSION_SECRET, CRM_ENABLED=true
npm install
npx prisma migrate dev
npm run seed                # chỉ dùng với DB local, lệnh này XOÁ dữ liệu cũ
npm run dev
```

Mở http://localhost:3000/crm. Tài khoản seed xem trong [README.md](README.md).

## 4. Biến môi trường

Danh sách đầy đủ có trong `.env.example`. Các biến bắt buộc hoặc liên quan trực tiếp đến CRM:

| Biến | Bắt buộc | Ý nghĩa |
| --- | --- | --- |
| `DATABASE_URL` | Có | Chuỗi kết nối PostgreSQL |
| `SESSION_SECRET` | Có | Chuỗi bí mật ký session, dài và ngẫu nhiên |
| `TZ` | Có trên Vercel | Đặt `Asia/Ho_Chi_Minh` để ngày giờ nhắc việc không lệch |
| `CRM_ENABLED` | Có để dùng CRM | `true` hoặc `1` để bật. Bỏ trống thì CRM tắt |
| `CRON_SECRET` | Có để chạy nhắc việc | Bảo vệ các endpoint cron. Bỏ trống thì cron luôn trả 401 |
| `GOOGLE_CHAT_SERVICE_ACCOUNT` | Tuỳ chọn | Gửi nhắc việc CRM vào Google Chat |
| `SMTP_*`, `GOOGLE_*`, `GROQ_API_KEY`, `GEMINI_API_KEY`, `BLOB_READ_WRITE_TOKEN` | Tuỳ chọn | Email, đăng nhập Google, Drive, biên bản họp AI. Xem DEPLOY.md |

Tạo chuỗi bí mật:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Không commit file `.env` thật. Không đặt tên file là `.env.production`, `.env.development` hay `.env.test` vì Next.js tự nạp các file này.

## 5. Build và deploy

| Lệnh | Khi nào dùng |
| --- | --- |
| `npm run build` | Build chuẩn trên Vercel. Chạy `prisma generate`, rồi `prisma migrate deploy` (chỉ khi `VERCEL_ENV=production`), rồi `next build` |
| `npm run build:app` | Build không chạy migration. Dùng khi migration đã được chạy riêng trước đó |
| `npm run start` | Chạy bản đã build |
| `npm run lint` | Kiểm tra lint |
| `npm test` | Chạy unit test |

Thứ tự deploy lên production:

1. Sao lưu database production và ghi lại tên hoặc thời điểm bản sao lưu.
2. Đặt biến môi trường trên Vercel: các biến ở mục 4. Để `CRM_ENABLED` trống nếu muốn deploy code trước rồi bật sau.
3. Deploy. Build Vercel production sẽ tự chạy 4 migration CRM. Nếu migration bị timeout khi chạy qua pooled URL, chạy `npx prisma migrate deploy` với URL trực tiếp (không pooled) rồi đổi Build Command sang `npm run build:app`.
4. Kiểm tra app cũ vẫn chạy bình thường khi CRM còn tắt.
5. Đặt `CRM_ENABLED=true`, redeploy, rồi vào `/admin` cấu hình CRM (mục 7).

## 6. Cron

`vercel.json` khai báo 6 cron. Cron của CRM là `/api/cron/crm-reminders`, chạy hằng ngày lúc 01:30 UTC (08:30 giờ Việt Nam).

Gói Vercel Hobby chỉ cho cron chạy tối đa 1 lần mỗi ngày. Cron `/api/cron/meeting-starts` chạy mỗi phút nên deploy trên Hobby sẽ lỗi. Có hai cách: dùng gói Pro, hoặc trên bản test bỏ cron này khỏi `vercel.json` và chỉ giữ các cron hằng ngày.

## 7. Cấu hình sau khi deploy

Vào `/admin`, phần cấu hình CRM:

1. Thêm người dùng được mở CRM vào danh sách "Người dùng CRM".
2. Thiết lập ma trận xếp hạng khách, lý do thua, huỷ, từ chối và ngày cutover.
3. Thiết lập "Độ sâu persona theo hạng" cho cả 5 hạng S, A, B, C và Chưa xếp hạng. Chọn "Không yêu cầu bổ sung" cũng được tính là đã thiết lập.

Kiểm tra cấu hình còn thiếu gì (chỉ đọc, không ghi DB):

```bash
npx tsx scripts/crm/prepilot-check.ts          # mã thoát 0 = đủ, 1 = còn thiếu, 2 = lỗi
npx tsx scripts/crm/prepilot-check.ts --json
```

## 8. Script CRM chạy tay

Các script này không thuộc build. Chỉ chạy khi được giao việc cụ thể.

| Script | Công dụng | Lưu ý |
| --- | --- | --- |
| `scripts/crm/prepilot-check.ts` | Báo cáo cấu hình CRM còn thiếu | Chỉ đọc |
| `scripts/crm/migrate-legacy-projects.ts` | Chuyển Project cũ sang Cơ hội: dry-run, apply, rollback | Mặc định chỉ cho DB test ở localhost. Production cần `CRM_MIGRATION_ALLOWED_DATABASES`, `--confirm-database`, bản sao lưu và phê duyệt theo checklist crm46 |
| `scripts/crm/seed-manual-check.ts` | Tạo dữ liệu mẫu để nghiệm thu | Chỉ chạy trên DB `taskflow_crm_test` ở localhost |

Cách dùng chi tiết ghi ở đầu mỗi file script.

## 9. Trạng thái nhánh (13/12/2026)

- 53/54 plan CRM đã xong. Còn crm46 là phát hành production, chưa thực hiện.
- Lần kiểm tra gần nhất (11 và 12/11/2026): 692/692 unit test, 211/211 integration test CRM, tsc và build qua, lint 0 lỗi.
- Bản thử online: https://taskflow-crm-theta.vercel.app/crm, dùng database test riêng.
- Cấu hình persona theo hạng chưa nhập giá trị thật.

## 10. Trước khi push lên GitHub

- Kiểm tra `git status`. Không đưa vào commit: `.env*` (trừ `.env.example`), `.codex-tmp/`, `.vercel/`, `debug.log`, các file `*.tsbuildinfo`, `mycreative-meet-extension.zip`.
- Chạy `npm run lint`, `npm test` và `npm run build:app` trước khi push.
- Tạo pull request vào `main`. Không merge thẳng.
