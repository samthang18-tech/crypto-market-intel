# Local Crypto Market Intelligence (Node.js + Express + EJS + Gemini AI Agent)

Ứng dụng Web phân tích tình báo thị trường Crypto (ưu tiên **BTC**, **ETH** và **vĩ mô**) chạy trên **Node.js + Express + EJS**, tích hợp thu thập tin tức đa nguồn (`config/sources.yaml`), khử trùng lặp đa lớp, phân loại sơ bộ NLP và **Gemini AI Market Analysis Agent** (`@google/genai`).

## Tính năng chính

- **Quét tin thủ công & cô lập lỗi từng nguồn:** Đọc cấu hình từ `config/sources.yaml` (RSS CoinDesk, Cointelegraph, The Block, Decrypt, Federal Reserve; tùy chọn X API v2 và CryptoQuant API).
- **Deduplication đa lớp & NLP Triage:** Chuẩn hóa URL, tiêu đề, băm 4 lớp (`dedup_key`, `url_fingerprint`, `title_fingerprint`, `content_fingerprint`), lọc spam/quảng cáo và ưu tiên tin BTC/ETH/Macro.
- **Gemini AI Market Analysis Agent (`@google/genai`):**
  - Chọn model trực tiếp trên giao diện: `gemini-4-hydrogen` (Gemini Flash — mặc định) hoặc `gemini-3.1-flash-lite`.
  - Tạo báo cáo có cấu trúc JSON Schema phân tầng **Tier 1 / Tier 2 / Tier 3**, tách chiều hướng **Bullish / Bearish / Neutral/Mixed** riêng cho **BTC** và **ETH**, phân biệt **Loại 1 (ngắn hạn/nhiễu)** và **Loại 2 (cấu trúc/xu hướng chính)**.
  - Hỏi đáp và phân tích chuyên sâu trực tiếp trên lô tin thị trường đã thu thập qua bảng **AI Market Analysis Agent**.

## Chạy ứng dụng

```bash
npm install
npm run dev
```

Server chạy tại `http://0.0.0.0:3000`.
