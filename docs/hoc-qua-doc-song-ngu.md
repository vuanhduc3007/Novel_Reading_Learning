# Học tiếng Trung bằng đọc sách song ngữ — phân tích & thiết kế lại

## 1. Vì sao app dịch chậm hoặc không dịch

| Nguyên nhân | Hậu quả | Đã sửa |
|---|---|---|
| Server gọi `translate.googleapis.com/translate_a/single`. Endpoint này đang trả **429 cho cả dải IP** (thử từ máy local và từ Render đều bị). | Gần như mọi câu → `failed`. | Chuyển sang `translate_a/t`: một POST gửi nhiều câu `q=…&q=…`, kết quả trả về là mảng **đúng thứ tự**. Có endpoint dự phòng `clients5…dict-chrome-ex`, endpoint bị 429 thì nghỉ 60 giây, và cache 5000 câu trên server. |
| Batch được ghép bằng marker `__CR0__` chèn vào văn bản rồi tách lại bằng regex. Google hay làm hỏng marker. | Câu bị `MALFORMED_PROVIDER_RESPONSE` và **không bao giờ tự thử lại**. | Bỏ marker, vì endpoint mới trả sẵn mảng. |
| Batch tối đa 10 câu / 500 ký tự (giới hạn độ dài URL của GET). | Một chương ~100 câu cần 10+ request. | Tăng lên 25 câu / 2500 ký tự (gửi bằng POST). Thử thật: 25 câu dịch xong trong ~1,2 giây. |
| Backend chạy Render free, ngủ khi không có truy cập, mất ~50 giây để khởi động lại. Client chỉ chờ 10 giây × 3 lần. | Lần mở đầu tiên trong ngày: cả chương báo lỗi. | Gọi `/api/health` để đánh thức server ngay khi mở reader. Request đầu chờ tối đa 60 giây, các request sau 20 giây. Thử tối đa 4 lần. |
| Câu đã `failed` được lưu trong IndexedDB và không bao giờ được xếp hàng lại. | Đã lỗi một lần là mất bản dịch vĩnh viễn. | Câu lỗi tự được thử lại một lần mỗi phiên khi lướt tới. |
| Chế độ "Khi cần" không dịch trước. | Bấm xong phải chờ mạng. | Dịch trước ở cả chế độ "Tự đọc trước"; bản dịch có sẵn nhưng bị làm mờ. |
| Endpoint `/api/translate/batch` **chưa được deploy** lên Render (gọi thì trả 404). | Bản production đang chạy không dịch được. | Cần deploy lại server (xem mục 5). |

## 2. Vì sao "hai cột song song" học kém hiệu quả

1. **Mắt luôn chọn đường dễ.** Khi câu tiếng Việt nằm ngay dưới câu tiếng Trung, người đọc sẽ đọc tiếng Việt để hiểu truyện, còn tiếng Trung chỉ được liếc qua. Các nghiên cứu eye-tracking về phụ đề song ngữ cho thấy cùng hiện tượng: phần lớn thời gian nhìn rơi vào dòng tiếng mẹ đẻ. Kết quả là đọc rất nhiều chương mà khả năng đọc tiếng Trung tăng rất ít.
2. **Không có bước tự nhớ lại (retrieval).** Ghi nhớ mạnh nhất khi người học *tự cố hiểu trước rồi mới kiểm tra* (testing effect — Roediger & Karpicke 2006; generation effect). Nếu đáp án luôn hiện sẵn thì bước này bị bỏ qua.
3. **Dịch theo câu không giải quyết đúng chỗ khó.** Theo Hu & Nation (2000) và Laufer & Ravenhorst-Kalovski (2010), muốn đọc hiểu mà không cần trợ giúp thì phải biết khoảng 95–98% số từ. Với 蛊真人 (tiên hiệp, nhiều thuật ngữ), người học trung cấp thường chỉ biết ít hơn nhiều. Chỗ khó nằm ở **từ**, nên cách hỗ trợ nên là chú giải từng từ (gloss — Hulstijn và cộng sự 1996). Một câu dịch nguyên văn không cho biết chữ nào nghĩa là gì.
4. **Máy dịch sai thuật ngữ và tên riêng.** Ví dụ thật từ server: Google dịch "方老魔" thành "Mạc Phương" / "Phương Lão Mộ", trong khi bản dịch người ghi đúng "Phương lão ma". Học từ bản dịch sai thì nhớ sai.

## 3. Những gì đã làm trong lần này

### 3.1 Chế độ **"Tự đọc trước"** (mặc định cho người dùng mới)
- Bản dịch được dịch sẵn nhưng **bị làm mờ**. Người học đọc câu tiếng Trung, tự đoán nghĩa, rồi bấm vào dòng mờ để đối chiếu. Bấm lần nữa để ẩn lại.
- Tra từ (hover / click) vẫn hoạt động như cũ, nên khi bí ở một từ thì tra từ trước, chưa cần mở cả câu.
- Ba chế độ trong phần cài đặt đều có dòng giải thích để người học biết nên dùng chế độ nào.

### 3.2 Bản dịch tham khảo do người dịch (căn chỉnh tự động)
Trang chi tiết sách → **"Nhập bản dịch tham khảo"** (EPUB/TXT). Khi đang đọc: nút **T** → **Bản dịch** → "Nạp lại bản dịch" (dùng file đã lưu, không phải chọn lại) hoặc "Chọn file khác"; chỗ đang đọc được giữ nguyên.
- Bản dịch người được ưu tiên hiển thị thay máy dịch: chính xác, tên riêng nhất quán (Phương Nguyên, Xuân Thu Thiền, Cổ Nguyệt…), không tốn request, dùng được khi offline.
- Bản dịch chỉ lưu trong IndexedDB của trình duyệt, không gửi lên server.
- **Thuật toán** (`src/features/reference/aligner.ts`):
  - Khung chính là Gale–Church: căn chỉnh dựa trên độ dài, cho phép các kiểu ghép 1-1, 1-2, 2-1, 2-2, 1-0, 0-1, 1-3, 3-1. Có thêm tín hiệu "đoạn mở bằng dấu ngoặc kép" để nhận ra hội thoại.
  - Hai bản không cùng cách chia chương (bản Trung 2334 chương, bản Việt 3811 chương). Vì vậy bản Việt được coi là **một dòng đoạn văn liên tục**. Mỗi chương tiếng Trung được căn với cửa sổ tiếp theo của dòng đó, và thuật toán tự quyết chương kết thúc ở đâu ("free end").
  - Nếu một chương không khớp chắc chắn (lời tựa, ghi chú tác giả, chương bị thiếu hoặc xáo trộn trong bản Việt), app **tìm lại vị trí** bằng hồ sơ độ dài các đoạn đầu chương trên toàn bộ dòng. Nếu vẫn không thấy thì bỏ qua chương đó (chương ấy dùng máy dịch) mà không làm lệch các chương sau.
  - Sau khi khớp theo đoạn, app khớp tiếp tới cấp câu. Khi người dịch gộp nhiều câu Trung thành một câu Việt, bản dịch được gắn vào câu cuối của nhóm.
- **Kiểm chứng trên 蛊真人 + "Cổ Chân Nhân – Bản Chuẩn"**: 2334/2334 chương nội dung được khớp. Chỉ bỏ qua lời tựa, trang bản quyền, tiêu đề quyển và 3 chương. Khoảng 200 nghìn cặp đoạn khớp 1-1. Sau bước khớp cấp câu, **316.354 / 319.207 câu (99,1%) có bản dịch người**. Kiểm tra ngẫu nhiên ở đầu, giữa và cuối sách đều đúng nghĩa. Cả cuốn chạy khoảng 18 giây.
- Sách nhập trước bản này không có thông tin đoạn văn, nên app phải ghép theo câu và kém chính xác hơn. Nên vào **"Thay thế / Nhập lại"** sách tiếng Trung rồi ghép lại bản dịch.

### 3.3 Sửa bộ tách câu
- Xuống dòng (hết đoạn) luôn là ranh giới câu. Trước đây tiêu đề chương bị dính vào câu đầu tiên.
- Dấu đóng ngoặc `”` đi cùng câu của nó. Trước đây `“…痛快！` và `”“方老魔…` bị cắt sai, làm hỏng cả máy dịch lẫn việc ghép bản dịch.
- Mỗi câu lưu thêm `paragraphIndex` để ghép bản dịch theo đoạn và để sau này hiển thị theo đoạn.

### 3.4 Chế độ **"Việt + chữ Hán"** (mặc định mới, dành cho người mới học)
Người mới học chưa đọc được câu tiếng Trung, nên "Tự đọc trước" quá sức. Chế độ này đảo ngược vai trò: **bản dịch tiếng Việt là văn bản chính**, và tiếng Trung được "cấy" dần vào nó (kỹ thuật *diglot weave*: đọc ngôn ngữ mẹ đẻ, các từ của ngôn ngữ mới thay vào dần dần).

- **Từ nào được cấy:** app tìm trong từng cặp câu (gốc ↔ bản dịch) xem từ Trung nào tương ứng với cụm Việt nào:
  - **Từ Hán-Việt** (chính xác nhất): mỗi chữ Hán phải khớp đúng âm Hán-Việt của âm tiết Việt ở cùng vị trí. Ví dụ 方源 ↔ "Phương Nguyên", 春秋蝉 ↔ "Xuân Thu Thiền", 天罗地网 ↔ "thiên la địa võng", 蛊师 ↔ "cổ sư". Người Việt học nhóm từ này dễ nhất: nghe đã quen, chỉ cần nhận mặt chữ.
  - **Từ thuần Việt hay gặp:** 你 ↔ "ngươi", 他 ↔ "hắn", 杀 ↔ "giết", 如此 ↔ "như vậy", 能够 ↔ "có thể"… lấy từ một danh sách (`scripts/hanviet-lexicon.json`). Mỗi mục đã được kiểm chứng trên cả bộ truyện. Bước kiểm chứng này từng loại oan các từ cơ bản nhất (知道, 说, 不, 有, 已经…) vì nghĩa Việt của chúng cũng dịch cho từ khác. Các từ đó nay nằm trong danh sách duyệt tay `scripts/hanviet-reviewed.json`, luôn được giữ. Bản dịch thuần Việt chỉ được dùng cho **cả từ**, không dùng như âm của từng chữ để ghép thành cụm khác.
- **Từ ghép không phải từ:** "từ độc lập" là từ 2 chữ trở lên xuất hiện đứng riêng ít nhất 5 lần trong sách (古月, 方源, 族长, 修行). Áp dụng hai quy tắc:
  - Cụm 4 chữ gồm hai từ độc lập (古月方源, 族长古月, 蛊师修行, 一块元石) là hai từ đứng cạnh nhau. App không ghép, không đếm và không đưa nó vào danh sách học; chỉ hai từ thành phần được tính. Từ ghép đã thuộc hoặc đang học từ trước được chuyển sang hai từ thành phần.
  - Một cụm không được cắt ngang một từ độc lập. Ví dụ 长古月博 cắt đôi 族长 trong 族长古月博, nên tên 古月博 được giữ nguyên.
  - Thành ngữ (天罗地网) và tên 3 chữ (古月博) không bị tách, vì các mảnh của chúng không đứng riêng.
- **Không ghép nửa cụm:**
  - Bản dịch dài được thử trước: 她 lấy cả "nàng ta", không để lại chữ "ta" thừa.
  - Một chữ đã có nghĩa thuần Việt chỉ ghép với nghĩa đó. 一 là "một", không ghép với "nhất" (thường là 最 hoặc 第一).
  - 这 chỉ ghép với "đây" khi sau đó là "là, chính, đúng, cũng".
  - Chữ nằm trong một cụm khó dịch cố định (一般, 之一, 一直…) không được coi là từ đứng riêng.
- **Ưu tiên từ đang hiện:** khi ghép, các từ đang học hoặc đã thuộc được tìm trước (theo từng chữ, không phụ thuộc bộ tách từ của trình duyệt). Vì vậy một cụm dài hơn không thể chiếm chỗ của chúng.
- **Chọn từ mới** (`src/features/immersion/chooseWords.ts`): khi có chỗ trống, app xét chương đang đọc và 2 chương kế tiếp.
  - Điểm của một từ = số lần gặp (tối đa 3 mỗi chương) × log₁₀(số lần trong cả sách / 3 + 1). Nhờ vậy từ gặp đều và dùng cả truyện thắng từ chỉ rộ lên ở một cảnh.
  - App lấy từ điểm cao nhất thỏa các giới hạn sau: chỉ một tên riêng còn hiện nghĩa; từ ngữ pháp chiếm tối đa khoảng 40% số từ đã gặp (我, 你, 他 được miễn lúc đầu); 20 từ đầu xen kẽ từ Hán-Việt và từ thuần Việt; không thêm từ trùng nghĩa hoặc dễ lẫn với một từ còn mới (但/但是, 能/可以/可能, 他/她, 初阶/中阶).
  - Không dạy mảnh: chữ đơn hầu như luôn đứng cạnh cùng một chữ (翠 trong 沈翠), số + lượng từ (一块), hoặc một chữ dính vào một từ quen (女蛊师).
  - Tên riêng được nhận ra nhờ viết hoa giữa câu trong bản dịch.
  - Đếm cả cuốn sách mất một lúc. Trong lúc chờ (sách mới, hoặc sau khi luật đếm đổi), app đếm riêng 3 chương sắp đọc để áp dụng đủ các giới hạn trên ngay từ những từ đầu tiên.
- **Từ mới đến đều:** mỗi chương thêm khoảng 1/5 số từ học cùng lúc (cỡ 10 → 2 từ), chương đầu tiên gấp đôi. Mô phỏng 40 chương đầu của 蛊真人 (người đọc không quên, không bấm): 78 từ mới, 54 từ thuộc, không chương nào thiếu từ mới, 7% chỗ học bị trống. Luật cũ chỉ theo số lần xuất hiện: 62 từ, 36 thuộc, 3 chương không có từ mới, 34% chỗ trống.
- **Mỗi lần chỉ học vài từ mới** (5/10/20/40, mặc định 10). Đây là mức trần, và chỉ tính các từ **còn hiện nghĩa** (từ mới, màu xanh):
  - Khi một từ đã qua giai đoạn hiện nghĩa (đang tự nhớ), nó vẫn hiện chữ Hán cho tới khi thuộc, nhưng nhường chỗ ngay cho một từ mới. Nhờ vậy từ mới không bị chặn trong lúc các từ cũ đang được ôn.
  - Một từ đã bắt đầu học mà không xuất hiện trong các chương sắp đọc thì nhường chỗ cho từ khác, nhưng vẫn hiện chữ Hán ở những chỗ có nó.
- **Tự đánh dấu đã thuộc:** bấm một từ trong câu gốc tiếng Trung rồi bấm "Đã thuộc – hiện chữ Hán". Nếu app không tự tìm được chữ Việt tương ứng trong câu (ví dụ 讨厌 ↔ "chán ghét" không phải Hán-Việt), bảng tra từ hiện câu tiếng Việt để người đọc chọn chữ đầu và chữ cuối. Cặp từ này được dùng ở cả cuốn sách và đồng bộ theo cài đặt.
- **Từ mới không hiện trong phần đã đọc:**
  - Phần đã đọc ở các lần trước (tính tới mốc lúc mở sách) chỉ hiện chữ Hán cho từ đã thuộc.
  - Từ mới được thêm giữa chừng chỉ xuất hiện từ chỗ đang đọc trở đi.
- **Chỉ đọc mới mới tính là gặp:**
  - Mỗi cuốn sách nhớ mốc đã đọc tới đâu. Đọc lại, màn hình lúc mở lại, hay phần đã đọc ở máy khác đều không tính.
  - Mỗi từ tính tối đa 3 lần mỗi chương, để lần gặp trải ra nhiều chương.
- **Từ có bốn mức hiển thị:**
  1. Từ mới: chữ Hán, nghĩa tiếng Việt nhỏ ở trên.
  2. Lần gặp 9–14: chỉ còn chữ cái đầu của nghĩa (元石 → "n… t…").
  3. Sau đó: chỉ còn chữ Hán, người đọc phải tự nhớ nghĩa. Gợi ý đang hiện trong một câu được giữ tới khi câu đó rời khỏi trang, không biến mất giữa lúc đọc.
     Trong cùng một đoạn, từ lần gặp thứ 4 gợi ý ngắn đi một bậc (nghĩa → chữ cái đầu → không có). Sau 40 câu không gặp, từ câu đang đọc dở khi mở lại sách, hoặc khi người đọc vừa phải bấm xem nghĩa, gợi ý hiện đủ như cũ.
  4. **Đã thuộc:** khi gặp 15 lần liên tiếp mà không cần xem nghĩa (hoặc người đọc bấm "Đã thuộc hẳn"). Từ đã thuộc luôn hiện chữ Hán ở mọi chỗ. Cách tính này đo khả năng nhớ thật, không chỉ số lần nhìn thấy: từ dễ thuộc sau khoảng 23 lần gặp, từ khó ở lại lâu hơn.
- **Bấm vào chữ Hán** mở thẻ từ: pinyin, nghe phát âm (giọng đọc của trình duyệt), âm Hán-Việt từng chữ, nghĩa trong câu, tối đa 2 từ đã gặp có chung chữ (蛊师 → 蛊, 元石 → 真元), trật tự từ với các từ đứng ngược tiếng Việt (这, 上…), các nút Đã thuộc hẳn / Từ điển / Bỏ qua.
- **Đoán trước, xem nghĩa sau:** với từ không còn hiện đủ nghĩa, thẻ che nghĩa lại. Người đọc tự nhớ, bấm để xem, rồi trả lời:
  - "Nhớ đúng": cộng 3 vào số lần gặp và chuỗi nhớ, mỗi từ một lần mỗi chương (giới hạn này chỉ nhớ trong phiên đọc).
  - "Chưa nhớ", hoặc xem nghĩa rồi đóng mà không trả lời: nghĩa hiện lại trong 3 lần gặp tiếp, chuỗi nhớ về 0.
  - Chỉ nghe phát âm, hoặc đóng khi chưa xem nghĩa: không đổi gì.
  - Từ đã thuộc mà trả lời "Chưa nhớ" thì quay lại học.
- **Cuối chương** có một dòng "Nhớ lại 3 từ vừa gặp": hỏi một từ sắp thuộc rồi tới các từ yếu nhất, trong câu của chương đó, cách tính như trên. Không tự mở, cuộn qua là bỏ, tắt được trong cài đặt đọc.
- **Trang Từ vựng** chia nhóm: từ mới, đang tự nhớ (x/15), đã thuộc, đã bỏ qua, đã lưu từ từ điển. Mỗi nhóm lọc được theo từ thông dụng / từ của truyện / tên riêng. Từ đã bỏ qua mà học lại thì tiếp tục từ số lần gặp cũ. Mở một từ để xem câu ví dụ trong các chương đã đọc.
- **Bấm vào một câu** để xem câu gốc tiếng Trung ngay bên dưới, với các từ đang học được tô màu. Mỗi từ trong câu gốc vẫn tra được bằng từ điển.
- **Dữ liệu Hán-Việt** (`src/data/hanviet.json`, khoảng 140 KB, chỉ tải khi cần) được dựng bằng `scripts/build-hanviet.mjs`:
  - Nguồn chính: trường `kVietnamese` của Unicode Unihan, có chuyển âm từ chữ phồn thể sang chữ giản thể.
  - Unihan thiếu nhiều âm, ví dụ 源 chỉ có "nguồn", 春 không có âm nào. Script học thêm từ các cặp câu đã căn chỉnh: nếu các chữ còn lại của một từ đã khớp âm, âm tiết ở vị trí còn lại là âm của chữ đó. Âm chỉ được nhận khi xuất hiện trong ít nhất hai từ khác nhau.
  - Cách học này cũng nhận nhầm cả bản dịch thuần Việt làm âm (事 → "trên", 是 → "là", 母 → "phụ"). Những âm đó tạo ra cụm ghép sai như 事实 ↔ "trên thực". Bước lọc (`scripts/hanviet-phonology.mjs`) dựa vào **quy luật tương ứng âm Hán-Việt – tiếng Phổ thông** (phụ âm đầu, vần, thanh điệu: 年 nián → niên, 时 shí → thời). Quy luật này được học từ các âm có trong từ điển. Âm học thêm nào không theo quy luật đó (một → 一 yī, hai → 两 liǎng) sẽ bị bỏ khỏi danh sách âm. Nếu chữ đó được ghép đứng riêng, bản dịch được chuyển sang danh sách từ thuần Việt. Hiện giữ lại 306 âm, chuyển 18, bỏ 110. Với dữ liệu sẵn có, chạy `node scripts/filter-learned-readings.mjs <thư mục Unihan>`.
  - Cuối cùng, các mục duyệt tay trong `scripts/hanviet-reviewed.json` được ghép vào: từ cơ bản, âm còn thiếu (碗 oản, 沈 thẩm, 刃 nhận…) và âm Hán-Việt thông dụng để hiển thị (你 nhĩ, không phải "nể"). Sửa file này xong, chạy `node scripts/apply-reviewed.mjs`.
- **Sách nhập bằng phiên bản cũ** không có thông tin đoạn văn. Khi ghép bản dịch, app ghép theo câu (vẫn đạt 2333/2344 chương), rồi **chia đoạn theo bản Việt**, nên không cần nhập lại sách.
- Nếu sách chưa có bản dịch người, đầu trang đọc có banner "Chọn file bản dịch" để ghép ngay tại đó.

### 3.5 Sửa lỗi "nhảy chương" và làm sạch bản dịch
- **Nguyên nhân nhảy chương:** reader chỉ hiển thị chương hiện tại ±1, các chương khác là khoảng giữ chỗ có chiều cao ước tính. Có ba vấn đề cộng lại:
  - Lúc một chương đang tải, khung xương tải chỉ cao vài trăm px, cả trang co lại.
  - Chiều cao ước tính vẫn là 65px/câu của chế độ song ngữ, cao hơn thực tế nhiều ở chế độ "Việt + Hán".
  - Bộ dò chương thấy khoảng trống ở đầu màn hình nên chuyển sang chương trước. Chương đó đang tải lại làm trang co tiếp, thế là chạy dây chuyền qua nhiều chương liền.
- **Đã sửa:**
  - Khung tải giữ đúng chiều cao dự kiến.
  - Chiều cao ước tính tính theo trung bình đo được ở các chương đã hiển thị.
  - Đổi chế độ, cỡ chữ, chiều rộng hay font thì xoá các chiều cao đã đo.
  - Neo vị trí đọc bằng JS: giữ câu đang ở đầu màn hình đứng yên khi nội dung phía trên đổi chiều cao. Cách này chạy được cả trên Safari, vốn không hỗ trợ `overflow-anchor`.
- **Bản dịch Cổ Chân Nhân** có khối quảng cáo cuối mỗi chương ("🔥 … Bấm nghe …", "▶️ Nghe Chương …", "(Nhớ bấm Đăng Ký Kênh YouTube …)"). Các khối này giờ bị loại khi ghép.
- Bản dịch ghép bằng phiên bản cũ được đánh dấu `referenceVersion` < 2, và banner ở đầu trang đọc sẽ nhắc chọn lại file để ghép lại.

### 3.6 Nguyên tắc: bản Trung là bản chính
Bản dịch người có chỗ thêm, có chỗ cắt. App luôn giữ **bản Trung đầy đủ của tác giả**. Đoạn nào bản dịch có thì dùng bản dịch người, đoạn nào không có thì giữ máy dịch. Không bao giờ được lấy văn bản ở chỗ khác trong sách nhét vào.

Lỗi trước đây: lời tựa, giới thiệu, trang bản quyền (không có trong bản Việt) bị gán nhầm đoạn truyện ở tận giữa sách. Nguyên nhân là thuật toán chỉ so độ dài câu, nên với chương ngắn rất dễ trùng hợp nhầm. Kiểm tra trên cả bộ, đã có 9 chương bị gán nhầm kiểu này.

Bây giờ một chương chỉ nhận bản dịch khi thoả cả bốn điều kiện:
1. Chương đủ dài: ít nhất 3 câu/đoạn và 150 chữ Hán. Trang tiêu đề quyển, trang bản quyền giữ máy dịch.
2. Nếu phải dò lại vị trí: chỉ dò trong vùng 2% bản dịch quanh chỗ đang ghép, và **chương kế tiếp phải khớp tiếp ngay sau đó**.
3. **Nội dung phải khớp:** các cặp câu phải chung tên riêng và từ Hán-Việt (方源 ↔ Phương Nguyên). Chương ghép đúng có trung bình khoảng 2,6 từ chung mỗi cặp, thấp nhất khoảng 0,7. Các chương bị ghép nhầm trước đây chỉ có 0–0,08.
4. Dòng thông tin ở đầu bản dịch ("Tác giả:", "Thể loại:", "— ★ —") bị bỏ. Các đoạn thừa ở đầu chương được phép không ghép với câu nào, thay vì bị gộp vào câu đầu.

Kết quả trên cả bộ (ghép theo câu): các trang đầu (制作说明, 版权信息, 内容简介, 序, 第一卷) không nhận bản dịch, 第一节 khớp đúng từ câu đầu, không còn lần nhảy xa nào, khớp 2330/2344 chương.

## 4. Lộ trình đề xuất (chưa làm), xếp theo hiệu quả / công sức

1. *(Đã làm một phần ở mục 3.4: âm Hán-Việt trong thẻ từ.)* **Âm Hán-Việt cho từng chữ/từ** (dạng ruby hoặc tooltip). Đây là lợi thế lớn nhất của người Việt: rất nhiều từ văn chương và tiên hiệp có âm Hán-Việt quen thuộc, ví dụ 天罗地网 → *thiên la địa võng*, 春秋蝉 → *Xuân Thu Thiền*, 魔头 → *ma đầu*. Nguồn dữ liệu: trường `kVietnamese` của Unicode Unihan (giấy phép mở) cùng một từ điển Hán-Việt. Từ điển trong tooltip nên hiện cả âm Hán-Việt bên cạnh pinyin.
2. **Theo dõi từ đã biết** (đánh dấu "đã biết" ngay trong tooltip; mặc định coi các từ HSK 1–3 là đã biết). Tô nhẹ những từ chưa biết, và hiển thị "chương này bạn biết 93% số từ" để người học chọn đoạn vừa sức (mục tiêu 95–98%).
3. **Gloss chọn lọc**: chỉ chú nghĩa trên những từ hiếm hoặc chưa biết, không dịch cả câu. Đọc càng nhiều thì gloss càng ít đi.
4. **Ôn tập ngắt quãng (SRS)** cho trang Từ vựng, mỗi thẻ kèm câu ngữ cảnh lấy từ sách. Nếu có bản dịch người thì dùng câu đó làm mặt sau của thẻ.
5. **Bảng thuật ngữ tự trích** từ các cặp câu đã căn chỉnh (方源 ↔ Phương Nguyên, 蛊师 ↔ cổ sư). Dùng để thay tên riêng trong kết quả máy dịch ở những chương chưa có bản người, và làm bộ thẻ "thuật ngữ của truyện".
6. **Đọc theo đoạn**: gom câu theo `paragraphIndex`, đọc hết cả đoạn tiếng Trung rồi mới mở bản dịch đoạn. Cách này gần với đọc thật hơn là ngắt từng câu.
7. **Nghe**: TTS tiếng Trung (Web Speech API `zh-CN`) cho câu hoặc đoạn đang đọc, để luyện song song nghe và đọc.
8. **Đo tiến bộ**: thống kê tỉ lệ câu phải mở bản dịch theo thời gian. Tỉ lệ này giảm dần là dấu hiệu khả năng đọc đang tăng thật.

## 5. Vận hành
- **Phải deploy lại backend** (Render) để có `/api/translate/batch` và endpoint dịch mới. Bản đang chạy trả 404 cho batch và 429 cho dịch đơn.
- Endpoint Google không chính thức nên có thể bị chặn bất cứ lúc nào. Muốn ổn định lâu dài thì nên có một provider trả phí (Google Cloud Translation, hoặc một LLM có kèm bảng thuật ngữ) đặt sau cùng interface `translateMany`.
- Render free vẫn ngủ khi không ai dùng. Warm-up chỉ che bớt thời gian chờ, không loại bỏ được. Nếu cần nhanh ngay từ request đầu thì nâng gói hoặc dùng một dịch vụ ping định kỳ.
