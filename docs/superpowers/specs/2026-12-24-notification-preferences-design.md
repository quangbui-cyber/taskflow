# Thiết kế: thông báo push, email và cấu hình theo người

Ngày 24/12/2026. Nhánh claude/notifications, tách từ origin/main 2190afe.
Trạng thái: chờ duyệt.

## 1. Mục đích

Điện thoại chỉ rung khi có việc thật sự cần người đó. Push trên PWA là kênh chính. Email bù cho người chưa bật push. Mỗi người tự chỉnh được kênh nhận.

Bối cảnh: khoảng 80% nhân sự đã cài app và bật push. Một số thông báo bị báo hai lần, trong khi được thêm vào dự án và vừa quá hạn lại không báo hoặc báo muộn.

### Mục tiêu

- Một thao tác tạo tối đa một push cho mỗi người.
- Sự kiện quan trọng không mất vì lỗi mạng hoặc máy tắt vài giờ.
- Việc đến hạn và quá hạn còn tồn gom thành một tin mỗi sáng.
- Người chưa bật push vẫn biết mình được giao việc, được nhắc tên, được thêm vào dự án.
- Hộp thư không bị thông báo họp che mất công việc. Mỗi cuộc họp chỉ chiếm tối đa một mục cho mỗi người.

### Không làm trong đợt này

- Google Chat: giữ nguyên hành vi, nội dung và lịch gửi hiện tại.
- Email duyệt IC, biên bản họp, sinh nhật và thư gửi khách hàng: giữ nguyên.
- Tắt tiếng theo dự án, tab Cần xử lý, mở đúng bình luận khi bấm @nhắc.

### Điều phải tránh

- Người đang bật push phải bật lại từ đầu.
- Tắt push làm mất thông báo trong app.
- Ngày đầu phát hành dồn push cho các việc quá hạn cũ.

## 2. Phương án đã xem xét

### Mức chi tiết của phần cấu hình

| Phương án | Đánh đổi |
|---|---|
| A. Hai chế độ | Nhanh, nhưng không tắt riêng được một nhóm |
| B. Công tắc theo nhóm, hai cột Điện thoại và Email | Đủ linh hoạt, gọn trong một màn hình |
| C. Chỉnh từng loại thông báo | Hơn 20 dòng, dễ tắt nhầm tin quan trọng |

Người dùng chọn B. Email mặc định chỉ bù cho người chưa bật push.

### Cách gửi (quyết định của người thiết kế)

| Phương án | Đánh đổi |
|---|---|
| Gửi ngay, lỗi thì thử lại tại chỗ | Ít code, nhưng mất tin khi tiến trình dừng, không dồn được giờ yên lặng |
| Lưu từng lượt gửi vào database, gửi ngay, cron gửi lại phần lỗi hoặc đang hẹn giờ | Thêm một bảng và một cron, nhưng gửi lại, hẹn giờ và thống kê dùng chung một chỗ |

Chọn cách thứ hai.

## 3. Phân loại

Mọi thông báo luôn được lưu trong hộp thư của app. Bảng dưới quy định kênh ngoài app.

| Nhóm trên màn hình | Sự kiện | Điện thoại | Email |
|---|---|---|---|
| Việc được giao, đổi hạn, quá hạn | TASK_ASSIGNED, đổi hạn (mới), vừa quá hạn (mới) | Bật | Tự động |
| @Nhắc tên tôi | COMMENT_MENTION | Bật | Tự động |
| Được thêm vào dự án | Thêm vào dự án (mới) | Bật | Tự động |
| Lịch họp | Lời mời, đổi giờ, đổi phòng hoặc link, hủy, nhắc ghi biên bản | Bật | Bật |
| Phê duyệt | FINANCE_APPROVAL_REQUEST, FINANCE_APPROVAL_DECISION, đơn nghỉ cần mình duyệt, kết quả đơn nghỉ của mình, đơn mình đã duyệt bị hủy | Bật | Bật, chỉ áp dụng cho nghỉ phép |
| Theo dõi và bình luận | COMMENT, TASK_UPDATED, TASK_COMPLETED, TASK_FOLLOW | Tắt | Không có |
| Tóm tắt mỗi sáng 09:00 | Việc đến hạn hôm nay, việc quá hạn còn tồn, họp hôm nay | Bật | Tự động |

Chỉ lưu trong app, không có công tắc: phản hồi họp, sửa tiêu đề hoặc nội dung họp, MEETING_RECAP_READY, MEETING_RECAP_FAILED, MEETING_RECAP_SHARED, RECOGNITION_RECEIVED, RECOGNITION_COMMENT, BIRTHDAY_GREETING, thông báo nghỉ phép gửi cho người chỉ theo dõi.

"Tự động" nghĩa là: bật khi người đó không có thiết bị push nào còn hợp lệ, tắt khi có. Khi người dùng tự gạt công tắc, lựa chọn của họ được giữ, không đổi theo thiết bị nữa. Màn hình hiện trạng thái đang có hiệu lực. MEETING_RECAP_PROMPT không gửi email.

Loại thông báo mới thêm sau này bắt buộc phải khai báo nhóm, thiếu thì lỗi biên dịch.

## 4. Quy tắc từng sự kiện

### Được thêm vào dự án

- Báo cho người thật sự mới vào, trừ người tự thực hiện. Bấm vào mở dự án.
- Áp dụng cho mọi đường vào: thêm một người, nhiều người, cả nhóm, Account được thêm khi tạo dự án, Account hoặc người duyệt được thêm khi sửa dự án.
- Bàn giao khi xóa tài khoản: người nhận có một thông báo duy nhất, ghi số dự án và số việc, mở trang công việc.

### Đổi hạn

- Báo người đang phụ trách khi hạn thay đổi hoặc bị bỏ, trừ khi họ tự đổi. Nội dung có hạn cũ và hạn mới.
- Vừa giao việc vừa đổi hạn trong một lần lưu: người mới chỉ nhận tin giao việc.
- Người theo dõi vẫn nhận cập nhật trong app như hiện nay. Người phụ trách đồng thời là người theo dõi chỉ có một mục.

### Vừa quá hạn

- Hạn có giờ: báo một lần cho mỗi hạn của mỗi việc, trong vòng 10 phút sau khi qua hạn, kể cả cuối tuần. Trong giờ yên lặng thì theo mục 5. Đổi hạn rồi lại quá hạn thì báo lần nữa.
- Người nhận là người phụ trách, chưa giao thì là người tạo.
- Hạn chỉ có ngày: không báo riêng, chỉ vào bản tóm tắt của ngày làm việc kế tiếp. Lý do: loại hạn này luôn hết lúc 23:59, báo riêng sẽ thành hai tin trong cùng một buổi sáng.
- Bỏ qua việc đã xong và dự án đã đóng, cùng điều kiện với cron nhắc việc hiện tại.
- Chỉ xét các hạn trôi qua sau thời điểm phát hành. Việc quá hạn cũ chỉ vào bản tóm tắt.

### Tóm tắt mỗi sáng

- 09:00 thứ Hai đến thứ Sáu, giữ lịch hiện tại. Giờ cố định trong đợt này.
- Mỗi người một mục trong app và một push. Ví dụ: "Hôm nay: 2 việc đến hạn, 10 việc quá hạn, 1 cuộc họp". Không có gì thì không gửi.
- Thay cho DEADLINE_REMINDER từng việc và MEETING_REMINDER từng cuộc họp. Bấm vào mở trang công việc, nếu chỉ có họp thì mở lịch họp.
- Email tóm tắt liệt kê tối đa 15 việc mỗi phần, mỗi việc có link.
- Chạy lại trong ngày không gửi lần hai.
- Cron này cũng gửi bản nhắc vào Google Chat và đang dựa vào thông báo từng việc để chống lặp. Khi bỏ thông báo từng việc, phải có dấu chống lặp riêng để Chat gửi đúng như hiện nay.

### Chống báo trùng

- Thêm lại người đang theo dõi: không tạo thông báo.
- Mời họp người kiêm ghi biên bản: một tin, ghi rõ cả hai vai trò. Áp dụng cho cả tạo và sửa lịch.

### Nghỉ phép

- Người gửi hoặc tự hủy đơn không nhận email về thao tác của chính mình.
- Quản lý chỉ theo dõi: lưu trong app, email giữ như hiện nay theo công tắc của họ.

### Họp trong hộp thư

Hiện trạng, tính từ code cho một cuộc họp 8 người, đổi giờ một lần, 7 người mời đều nhận lời cả hai lần, có biên bản:

| | Mục trong app hiện nay | Sau thay đổi | Email hiện nay | Sau thay đổi |
|---|---|---|---|---|
| Người tổ chức | 17 (14 phản hồi, nhắc họp, nhắc ghi, biên bản xong) | 1 | 3 | 3, thư lịch gom một chủ đề |
| Mỗi người dự | 4 (mời, đổi giờ, nhắc họp, biên bản) | 1 | 3 | 3, thư lịch gom một chủ đề |

- Mỗi người có một mục duy nhất cho mỗi cuộc họp. Sự kiện mới cập nhật chính mục đó, không tạo mục mới. Chuỗi họp lặp lại có một mục cho lời mời cả chuỗi, buổi nào có thay đổi riêng thì buổi đó có mục riêng.
- Mục trở lại trạng thái chưa đọc và lên đầu khi: có lời mời, đổi giờ, đổi phòng hoặc link, hủy, có người từ chối, biên bản sẵn sàng hoặc lỗi, biên bản được chia sẻ. Các thay đổi khác cập nhật im lặng.
- Phản hồi hiện thành số đếm trên mục của người tổ chức, ví dụ "5 tham dự, 1 từ chối, 1 chưa trả lời". Người nhận lời không tạo chưa đọc.
- Nhắc họp trong ngày chỉ nằm trong bản tóm tắt sáng.
- Bấm lưu mà không đổi gì: không thông báo, không email. Hiện nay lần lưu nào cũng báo cho mọi người.
- Người đã từ chối không nhận cập nhật nữa, trừ khi đổi giờ vì khi đó mọi người được hỏi lại.
- Họp đã kết thúc hoặc đã hủy quá một ngày tự thành đã đọc, trừ mục biên bản cần người tổ chức xử lý.
- Mục cũ đã tạo trước khi phát hành giữ nguyên, tự hết sau 30 ngày.

Trang Thông báo gom họp vào một khối thu gọn ở đầu danh sách, phần còn lại là công việc:

```
Thông báo                                   [Cài đặt]
Tất cả   Chưa đọc 4   Lưu trữ

Lịch họp   2 lời mời chờ trả lời, 1 đổi giờ       [v]

Lan giao cho bạn "Chốt checklist sân khấu"   10 phút
Quang nhắc bạn trong "Duyệt layout KV"         1 giờ
```

- Mở khối thì thấy từng cuộc họp, lời mời có nút Tham dự và Từ chối ngay tại chỗ. Không có gì mới thì khối thu về một dòng không có số.
- Số trên chuông, số ở tab Chưa đọc và số mục chưa đọc thật sự phải khớp nhau, cùng tính 7 ngày gần nhất.

### Email lịch họp

- Chỉ gửi khi: mời, đổi giờ, đổi phòng hoặc link, hủy, bị bỏ khỏi danh sách. Đổi tiêu đề hoặc nội dung không gửi email.
- Người tổ chức vẫn nhận thư mời, đổi giờ và hủy, vì đây là cách duy nhất hiện có để cuộc họp vào Google Calendar của họ.
- Người đã từ chối không nhận thư cập nhật, trừ khi đổi giờ.
- Hủy một buổi của chuỗi chỉ gửi email nếu buổi đó từng được gửi qua email. Hiện nay thư hủy vẫn đi dù người nhận chưa từng có thư mời của buổi đó.
- Các thư lịch của cùng một cuộc họp dùng chung tiêu đề và mã luồng để Gmail gom vào một chủ đề. Cần thử trên Gmail thật.

- Người tắt email Lịch họp không nhận thư mời mới.
- Đã nhận thư mời của cuộc họp nào thì vẫn nhận thư đổi giờ và hủy của cuộc họp đó, để lịch trong Google Calendar không sai. Cuộc họp tạo trước khi phát hành coi như đã gửi thư mời cho mọi người.

## 5. Giờ yên lặng

- Mặc định 21:00 đến 07:00 giờ Việt Nam, bật sẵn. Mỗi người tắt được và đổi được giờ bắt đầu, giờ kết thúc theo bước 30 phút. Các mốc 07:00 trong tài liệu này hiểu là giờ kết thúc của từng người.
- Push và email bù phát sinh trong khung này được giữ đến 07:00, gộp thành một tin. Chỉ có một mục thì gửi nguyên nội dung mục đó. Từ hai mục thì ghi số lượng và mở trang Thông báo.
- Mục đã đọc trong app trước 07:00 không gửi nữa.
- Vẫn gửi ngay: @nhắc, nhắc ghi biên bản, lời mời hoặc thay đổi của cuộc họp bắt đầu trước 09:00 sáng gần nhất.
- Email lịch họp và nghỉ phép gửi ngay như hiện nay.

## 6. Độ tin cậy

- Tin quan trọng chờ được 24 giờ khi máy tắt. Nhắc ghi biên bản hết hiệu lực khi cuộc họp kết thúc.
- Mức ưu tiên cao cho push báo ngay, mức thường cho tóm tắt và nhóm Theo dõi.
- Hai sự kiện khác nhau trên cùng một việc đều phải rung, nên mỗi sự kiện có tag riêng. Không dựa vào renotify hay việc thay tin cũ theo tag, vì iOS từng có lỗi không thay tin và renotify chưa được mọi trình duyệt hỗ trợ.
- Dịch vụ push đã nhận tin thì không gửi lại, tránh trùng trên iPhone. "Đã nhận" không có nghĩa máy đã hiện tin, trang Admin ghi là đã gửi.
- Service worker luôn phải hiện thông báo cho mọi push nhận được. iOS có thể hủy đăng ký nếu push không hiện gì. Vì vậy mục đã đọc phải được lọc ở máy chủ trước khi gửi.
- Dịch vụ push trả 429 thì chờ theo Retry-After.
- Lỗi tạm thời (mất kết nối, quá thời gian, 429, 5xx, SMTP 4xx) được gửi lại, tối đa 5 lần trong khoảng 1 giờ. Lỗi vĩnh viễn thì dừng. Chỉ gửi lại cho thiết bị hoặc địa chỉ chưa nhận được.
- Email bù chờ 10 phút. Mục đã đọc trong app thì không gửi, nhiều mục trong lúc chờ gộp thành một email.
- Push hỏng hẳn trên mọi thiết bị của một người, hoặc hết số lần gửi lại: sự kiện đó được gửi bù qua email, nếu công tắc Email của nhóm đang ở chế độ tự động.
- Hộp thư chạm hạn mức ngày: bỏ email tóm tắt trước, các email còn lại chờ và gửi lại trong tối đa 24 giờ thay vì dừng sau 1 giờ. Thư khách hàng giữ cách xử lý hiện có.
- Hai lượt cron chạy chồng nhau không gửi trùng.
- Trước khi gửi, kiểm tra lại: tài khoản còn hoạt động, còn trong dự án, công tắc còn bật.
- Lỗi gửi không làm hỏng hoặc làm chậm thao tác chính.
- Email họp và nghỉ phép dùng chung cơ chế gửi lại.
- Service worker phải cho phép mở trang công việc, hiện chưa có trong danh sách.

## 7. Màn hình

### Cài đặt thông báo

Nằm ở trang con của Thông báo, mở bằng nút Cài đặt trên trang Thông báo. Thay cho khung "Thông báo trên thiết bị" hiện tại.

```
Cài đặt thông báo
                                      Điện thoại   Email
Việc được giao, đổi hạn, quá hạn        [bật]      [tắt]
@Nhắc tên tôi                           [bật]      [tắt]
Được thêm vào dự án                     [bật]      [tắt]
Lịch họp                                [bật]      [bật]
Phê duyệt                               [bật]      [bật]
Theo dõi và bình luận                   [tắt]
Tóm tắt mỗi sáng 09:00                  [bật]      [tắt]

Giờ yên lặng   [21:00] đến [07:00]      [bật]

Thiết bị đã bật
  iPhone      dùng hôm nay              [Gỡ]
  Chrome      dùng 3 ngày trước         [Gỡ]
[Bật trên thiết bị này]   [Gửi thử]
```

- Gạt công tắc là lưu ngay, lỗi thì trả về trạng thái cũ và báo lỗi.
- Chưa có thiết bị nào thì cột Điện thoại bị mờ, nút Bật trên thiết bị này nổi bật. Trang Thông báo cũng hiện nút này.
- Giữ các trạng thái hiện có: chưa hỗ trợ, bị chặn, iPhone cần thêm vào màn hình chính.
- Gỡ một thiết bị thì thiết bị đó không tự đăng ký lại khi mở app, cho đến khi người dùng bật lại trên chính máy đó. Các trường hợp tự khôi phục hiện có, như sau khi đổi mật khẩu, vẫn phải chạy.
- Theo docs/DESIGN_GUIDELINES.md, không thêm chữ giải thích dưới công tắc. Dùng tốt ở bề rộng 375px và bằng bàn phím.

### Trang cho Admin

Trong khu vực Admin: danh sách nhân sự đang hoạt động, số thiết bị, lần dùng gần nhất, số lượt gửi lỗi 7 ngày qua. Lọc được người chưa bật push. Không hiện nội dung thông báo và không sửa được cài đặt của người khác.

## 8. Ràng buộc

- Nhánh codex/phase18-workload và codex/phase17-crm đang sửa notify, pushPolicy, webPush và cron nhắc việc. Giữ cách gọi notify và deliverPush, chỉ mở rộng. Khóa chống trùng dùng cùng dạng với Phase 18: dedupeKey là hàm nhận userId.
- Phần này phát hành từ main trước Phase 17 và Phase 18. Hai nhánh đó gộp main vào rồi mới phát hành. Khi gộp: việc CRM và bước công việc quá hạn được cộng vào bản tóm tắt, việc chờ duyệt thuộc nhóm Phê duyệt, các loại CRM_ được xếp nhóm. Hàm tạo bản tóm tắt phải nhận thêm được nguồn việc mới, nhưng chưa viết phần CRM trong đợt này.
- Migration chạy tự động khi deploy, nên chỉ được thêm bảng hoặc cột, không xóa.
- Cron chạy mỗi phút phải dùng cơ chế ngủ trong lib/cronWake.ts để Neon được nghỉ.
- Hộp thư SMTP dùng chung với thư khách hàng. Google công bố 2.000 thư mỗi ngày cho tài khoản Workspace trả phí và 500 cho bản dùng thử, chạm mức thì bị khóa gửi tối đa 24 giờ. Cần xác nhận loại tài khoản đang dùng. Email tóm tắt gửi lần lượt, không dồn một lúc.
- Không ghi nội dung thông báo, endpoint hoặc khóa thiết bị vào log.
- Next.js 16.5.3 khác các bản trước, đọc tài liệu trong node_modules/next/dist/docs trước khi viết.

## 9. Tiêu chí nghiệm thu

1. 10 việc quá hạn và 2 việc đến hạn hôm nay: đúng một push lúc 09:00.
2. Thêm cả nhóm có 3 người mới và 2 người cũ: đúng 3 thông báo.
3. Người không có thiết bị được giao việc: nhận một email. Sau khi bật push: nhận push, không nhận email.
4. Người đã tự bật email rồi bật push: nhận cả hai.
5. Tắt nhóm @Nhắc: mục vẫn có trong app, không có push.
6. Giao việc lúc 22:00: điện thoại im, 07:00 nhận tin. @Nhắc lúc 22:00: rung ngay.
7. Hai @nhắc liên tiếp trên cùng một việc: rung hai lần.
8. Dịch vụ push trả 503 rồi hoạt động lại: nhận đúng một tin.
9. Việc hạn 17:00 thứ Sáu: báo quá hạn trong 10 phút, không lặp lại sáng thứ Hai ngoài bản tóm tắt.
10. Tắt email họp sau khi đã nhận thư mời: vẫn nhận thư hủy.
11. Gỡ thiết bị rồi mở lại app trên máy đó: không tự bật lại.
12. Việc hạn thứ Sáu không có giờ: không báo cuối tuần, có trong bản tóm tắt sáng thứ Hai.
13. Thiết bị duy nhất đã hết hiệu lực, có người giao việc: nhận email bù cho chính lần đó.
14. Cuộc họp 8 người ở mục 4: người tổ chức và mỗi người dự có đúng một mục trong hộp thư.
15. Mở form sửa họp rồi lưu, không đổi gì: không ai nhận thông báo hay email.
16. Hủy buổi thứ ba của một chuỗi chưa từng gửi email cho buổi đó: có thông báo trong app, không có email.
17. Số trên chuông bằng số ở tab Chưa đọc trong mọi trường hợp trên.
18. Tin Google Chat trước và sau thay đổi giống hệt nhau, kể cả khi chạy cron hai lần.

Kiểm thử tự động bao các quy tắc trên. Trước khi phát hành cần thử thật trên một iPhone và một máy Android.

## 10. Để người triển khai quyết định

- Cấu trúc bảng lưu lượt gửi và lưu cài đặt, tên các loại thông báo mới, thời gian lưu lượt gửi (tối đa 30 ngày).
- Khoảng cách giữa các lần gửi lại.
- Tên hiển thị của thiết bị lấy từ trình duyệt.
- Mẫu email, theo kiểu các email nội bộ hiện có.
- Cách chia thành các bước và thứ tự.

## 11. Nguồn đã đối chiếu

- Push và renotify: https://developer.mozilla.org/en-US/docs/Web/API/Notification/renotify
- TTL, mức ưu tiên, mã lỗi push: https://web.dev/articles/push-notifications-web-push-protocol
- Push trên iPhone: https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/
- Lỗi thay tin theo tag trên iOS: https://bugs.webkit.org/show_bug.cgi?id=258922
- Hạn mức Gmail Workspace: https://knowledge.workspace.google.com/admin/gmail/gmail-sending-limits-in-google-workspace
- Linear, email chỉ gửi khi chưa đọc và có gộp: https://linear.app/docs/notifications
- GitHub, giờ làm việc tự chỉnh: https://docs.github.com/en/account-and-profile/managing-subscriptions-and-notifications-on-github/setting-up-notifications/configuring-notifications
