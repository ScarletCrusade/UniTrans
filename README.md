# UniTrans Studio — Unity Translator & Deep Managed Stat/Save Editor

**UniTrans Studio** là công cụ all-in-one (kiểu MTool chuyên sâu riêng cho **Unity Mono & Unity IL2CPP**) giúp:
1. **Dịch toàn bộ game Unity theo thời gian thực** (hộp thoại, menu, cài đặt, nút bấm, UI tĩnh từ prefab/scene) với bộ vá **Font tiếng Việt động** (không lỗi ô vuông `□□□`) và tự co chữ vừa khung UI.
2. **Quét & chỉnh sửa chỉ số thực trong bộ nhớ C# Managed** (`money`, `gold`, `point`, `stats`, `affection`, `lust`, `flag`, `CG unlock`...) khắc phục hoàn toàn các điểm yếu của Cheat Engine để **game ăn giá trị ngay lập tức và lưu thẳng vào file Save**.

---

## Tính năng nổi bật

### 1. Hỗ trợ cả Unity Mono & Unity IL2CPP (x64 / x86)
- Kéo thả file `Game.exe` vào app: tự động phân tích header PE (`x64`/`x86`), phát hiện **Unity Mono** vs **Unity IL2CPP**, phiên bản Unity, `CompanyName/ProductName`, thư mục Save và cảnh báo nếu game đã có sẵn `XUnity.AutoTranslator`.
- Tự động tải/quản lý **BepInEx 5 (Mono)** và **BepInEx 6 (IL2CPP)** + triển khai `UniTrans.Mono.dll` / `UniTrans.IL2CPP.dll` không phá hỏng file gốc của game. Có nút **Gỡ Hook sạch (Clean Unhook)**.

### 2. Dịch toàn bộ văn bản & UI + 9 Bộ Máy Dịch
- Hook trực tiếp vào `TMPro.TMP_Text` (`TextMeshPro` / `TextMeshProUGUI`), `UnityEngine.UI.Text` (gồm cả Utage `UguiNovelText`), `UnityEngine.TextMesh`, `UIElements.TextElement`, kèm bộ quét định kỳ UI tĩnh và bộ chống spam chữ chạy từng ký tự (Typewriter Debouncer) + tự giãn `maxVisibleCharacters`.
- **9 nguồn dịch tích hợp:**
  - **Miễn phí không cần API key:** Google Translate Free, Bing/Edge Translate Free.
  - **AI Cloud API:** Google Gemini, OpenAI / OpenRouter / DeepSeek, Anthropic Claude (kèm prompt chuyên VN/R18 tiếng Việt tự nhiên).
  - **AI Offline cục bộ (Không kiểm duyệt R18):** Ollama, LM Studio, SakuraLLM.
  - **DeepL API (Free & Pro)** + **Xuất/Nhập chuẩn MTool `ManualTransFile.json` & XUnity `.txt`**.
- **Từ điển Glossary** theo từng game (tên nhân vật, xưng hô, thuật ngữ R18) và sửa bản dịch trực tiếp đẩy ngay lên màn hình game đang chạy.
- **Phím tắt ngay trong game:** `F8` (mở Quick HUD nổi) • `Alt+T` (bật/tắt dịch) • `Alt+R` (quét lại toàn bộ UI màn hiện tại).

### 3. Quét & Sửa Chỉ Số Vượt Trội Cheat Engine (Lưu được vào Save)
- **Tìm nhanh theo tên biến & Preset R18/RPG:** Quét trực tiếp metadata C# trên `Static Singletons`, `DontDestroyOnLoad`, `MonoBehaviour`, `ScriptableObject`, `List/Array`, `Dictionary<K,V>` với preset 1 bấm (`Tiền/Gold`, `Hảo cảm/Lust/R18`, `HP/MP/Point`, `Flag/CG`, `Vật phẩm`).
- **Quét biến động (First Scan / Next Scan) trên Managed Heap:** Không bị Garbage Collector dời địa chỉ như Cheat Engine!
- **Tự động giải mã chống cheat:** Tự động đọc và mã hóa lại `ObscuredInt` / `ObscuredFloat` (Anti-Cheat Toolkit / ACTk), ghi qua `UniRx.ReactiveProperty<T>.Value`, ghi ngược `struct` lồng nhau và ưu tiên gọi **Property Setter** để đồng bộ UI & Save.
- **Phân loại tự động:** Gắn nhãn **`SAVEABLE DATA`** vs **`UI ONLY`** để tránh sửa nhầm bản sao hiển thị.
- **Khóa giá trị (Freeze 🔒)** + **Gọi Hàm Trực Tiếp (`Method Invoker ⚡`)** (VD: `AddMoney`, `UnlockAllCG`, `SaveGame`).
- **Sửa File Save & PlayerPrefs:** Tự quét `Application.persistentDataPath` (JSON, GZip-JSON / Easy Save 3, XML) kèm **tự động sao lưu (Auto-Backup)** trước mỗi lần ghi, và chỉnh trực tiếp Windows Registry `PlayerPrefs`.

---

## Cách chạy & biên dịch

```powershell
# 1. Cài dependencies (nếu chưa cài)
npm --prefix apps/desktop install

# 2. Biên dịch C# Unity Plugins (UniTrans.Mono.dll & UniTrans.IL2CPP.dll)
npm run build:plugins

# 3. Biên dịch Desktop App
npm run build:desktop

# 4. Chạy Desktop App (chế độ dev hoặc production)
npm run dev
# hoặc
npm run start

# 5. Đóng gói file .exe độc lập cho Windows (ra thư mục release/)
npm run dist:exe

# 6. Chạy toàn bộ unit & integration tests (C# xUnit + TypeScript Vitest)
npm run test
```
