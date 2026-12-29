# App chấm trắc nghiệm (bản 2)

Bản sao riêng của app chấm trắc nghiệm, dữ liệu tách khỏi bản gốc.

Chấm bài trắc nghiệm bằng ảnh chụp phiếu trả lời ba phần (nhiều lựa chọn, đúng sai, trả lời ngắn), chạy ngay trong trình duyệt của điện thoại.

1. Nạp file sổ điểm chi tiết (.xls) của lớp tải từ vnEdu.
2. Chọn cột điểm cần chấm.
3. Nạp file đáp án Excel BTPRO.
4. Chụp từng phiếu. App đọc số báo danh, mã đề, chấm điểm và hiện họ tên học sinh.
5. Lưu điểm vào đúng file sổ điểm đã nạp.

Sổ điểm, đáp án, ảnh phiếu và kết quả chấm chỉ nằm trong trình duyệt của máy đang dùng, không gửi đi đâu. Kho mã này không chứa dữ liệu học sinh.

Có thể bật tự nhận tên học sinh: app gửi riêng ảnh dòng "Họ và tên" đến Gemini API (Google) bằng khoá API của người dùng để đọc chữ viết tay, rồi dò tên trong danh sách lớp ngay trên máy. Tính năng này tắt cho đến khi người dùng nhập khoá.

Có thể ghép hai máy: máy tính nạp sổ điểm và đáp án, điện thoại quét mã QR để chụp phiếu, bài chấm tự gửi về máy tính. Hai máy nối trực tiếp với nhau qua kênh mã hoá.

Thư viện dùng kèm: [SheetJS](https://sheetjs.com) đọc và ghi Excel (Apache-2.0), [PeerJS](https://peerjs.com) nối hai máy (MIT), [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) vẽ mã QR (MIT).
