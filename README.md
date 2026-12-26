# UniTrans Studio

**All-in-one Real-Time Translator & Stats/Save Editor for Unity Games (Mono & IL2CPP) — by [ScarletCrusade](https://github.com/ScarletCrusade/UniTrans).**

> **100% Free & Open-Source:** This tool is completely free. If you paid money for this tool, you have been scammed!
> **Hoàn toàn miễn phí:** Đây là công cụ hoàn toàn miễn phí. Nếu bạn phải trả tiền để mua tool này, bạn đã bị lừa đảo (scam)!

[English](#-english) | [Tiếng Việt](#-tiếng-việt)

---

## 🇬🇧 English

### What is UniTrans Studio?
**UniTrans Studio** is a desktop tool (similar to MTool, built specifically for **Unity**) that lets you:
- **Translate the entire game in real time:** dialogue, menus, settings, buttons, and UI — with automatic font fallback (no `□□□` missing characters) and auto-fit text sizing.
- **Edit in-game stats that Cheat Engine struggles with:** money, gold, points, HP/MP, flags,... and CG unlocks — directly inside Unity's live game data so changes **apply immediately and persist in save files**.

### Key Features
- **Drag & Drop, Steam Auto-Detection & Persistent Library:** Drop any Unity `Game.exe`, click **Scan Steam Library**, or click **Recover Hooked Games** to restore previously hooked games in 1 click. Your game library, translations, settings, backups, and cached runtimes are stored permanently in `%APPDATA%\UniTrans Studio\UniTransData` so **nothing is lost when updating versions** (create an empty `portable.mode` file next to the `.exe` if you prefer USB portable storage). Automatically detects **Mono** vs **IL2CPP** (`x64`/`x86`) cleanly without modifying original game files (includes 1-click **Clean Unhook**).
- **14-Language UI & Translation Support:** Full native interface and real-time game translation (with automatic script-aware Windows font fallbacks for zero `□□□` boxes) across **English**, **Tiếng Việt**, **ไทย (Thai)**, **Bahasa Indonesia**, **Bahasa Melayu**, **Filipino (Tagalog)**, **မြန်မာ (Burmese)**, **ខ្មែរ (Khmer)**, **ລາວ (Lao)**, **한국어 (Korean)**, **Русский (Russian)**, **Português (Portuguese)**, **简体中文**, and **日本語**.
- **9 Translation Engines:**
  - **Free (No API Key):** Google Translate, Bing/Edge Translate
  - **Cloud AI:** Gemini, OpenAI / OpenRouter / DeepSeek, Claude
  - **Local Offline AI (Unfiltered):** Ollama, LM Studio, SakuraLLM
  - **DeepL API** + Glossary manager + **MTool `ManualTransFile.json`** & XUnity import/export
- **Smart Stat & Save Editor:**
  - Instant search by variable name or 1-click presets (*Money*, *Stats*, *Affection/Lust*, *Flags/CG*, *Items*)
  - Value-change scanner (*First Scan / Next Scan*) immune to memory shifts and encrypted values (`ObscuredInt` / `ReactiveProperty`)
  - Value Lock (**Freeze**), direct **Save File Editor** (JSON / Easy Save 3 / XML with auto-backup), and **PlayerPrefs** editor
- **Assembly-CSharp / IL2CPP Method Patcher (Harmony) & Speedhack:** Patch live C# game methods in RAM across both Mono & IL2CPP (Skip/NOP `TakeDamage`/`SpendMoney`, Force Return `true`/`false`/constant on `IsUnlocked`/`GetCost`, Multiply input/output ×10 on `GainMoney`/`AddExp`) plus universal `Time.timeScale` Speedhack (`0.25x–10x`) — zero original files modified and saved per game.
- **Universal Unity Unmosaic (`Alt + M`):** 1-click **Install / Restore Unmosaic** for Mono & IL2CPP (hides runtime mosaic overlays, zeroes mosaic shader parameters, disables camera mosaic scripts & flips censor flags — persists even without UniTrans open without modifying original game files).
- **In-Game Shortcuts:** `F8` Quick HUD • `Alt + T` Toggle translation • `Alt + M` Toggle Unmosaic • `Alt + R` Rescan screen UI

### Quick Start (No Setup Needed)
1. Download **`UniTrans-Studio-Portable.exe`** from [**Releases**](https://github.com/ScarletCrusade/UniTrans/releases).
2. Place it in a dedicated folder (e.g. `D:\UniTrans\`) and double-click to run *(if Windows SmartScreen appears, click **More info → Run anyway**)*.
3. Drag & drop your Unity `Game.exe` into the app, pick your translation engine, and click **Install & Launch**.

### Build from Source (For Developers)
Requires **Node.js 20+** and **.NET 8+ SDK**:
```powershell
npm --prefix apps/desktop install
npm run build:plugins
npm run build:desktop
npm run start          # Run desktop app
npm run dist:exe       # Package standalone Windows .exe into release/
```

---

## 🇻🇳 Tiếng Việt

### UniTrans Studio là gì?
**UniTrans Studio** là công cụ all-in-one (kiểu MTool, thiết kế riêng cho **game Unity**) giúp bạn:
- **Dịch toàn bộ game theo thời gian thực:** hộp thoại, menu, cài đặt, nút bấm và giao diện — tự động vá font tiếng Việt (không bị lỗi ô vuông `□□□`) và tự co chữ cho vừa khung.
- **Quét & chỉnh chỉ số nơi Cheat Engine hay bó tay:** tiền, chỉ số, HP/MP, mở khóa CG... — tác động trực tiếp vào dữ liệu gốc của Unity nên **game ăn ngay lập tức và lưu giữ được trong file Save**.

### Tính năng chính
- **Kéo thả, Tự nhận diện Steam & Nhớ thư viện qua mọi bản cập nhật:** Kéo thả file `Game.exe`, bấm **Quét game từ Steam Library**, hoặc bấm **Tìm game đã từng Hook** để khôi phục ngay các game đã cài plugin chỉ với 1 bấm. Thư viện game, bản dịch, cài đặt, sao lưu và BepInEx được lưu cố định tại `%APPDATA%\UniTrans Studio\UniTransData` nên **cập nhật bản mới không bao giờ phải add lại game từ đầu** *(tạo file rỗng `portable.mode` cạnh file `.exe` nếu muốn lưu di động trên USB)*. Tự nhận diện **Mono** / **IL2CPP** (`x64`/`x86`) không chạm file gốc (có nút **Gỡ Hook** 1 bấm).
- **Hỗ trợ 14 ngôn ngữ (Giao diện & Dịch game):** Chuyển đổi tức thì giữa **Tiếng Việt**, **English**, toàn bộ khu vực **Đông Nam Á (ASEAN)** (**Thái Lan, Indonesia, Malaysia, Philippines, Myanmar, Campuchia/Khmer, Lào**), cùng **Hàn Quốc, Nga, Bồ Đào Nha, Trung Quốc, Nhật Bản** — kèm tự động vá font hệ thống theo từng hệ chữ (không lỗi ô vuông `□□□`).
- **9 nguồn dịch linh hoạt:**
  - **Miễn phí không cần key:** Google Translate, Bing/Edge Translate
  - **AI Cloud API:** Gemini, OpenAI / OpenRouter / DeepSeek, Claude
  - **AI chạy cục bộ offline (không kiểm duyệt):** Ollama, LM Studio, SakuraLLM
  - **DeepL API** + Từ điển **Glossary** + Xuất/nhập file dịch chuẩn **MTool `ManualTransFile.json`** & XUnity
- **Chỉnh chỉ số & File Save thông minh:**
  - Tìm nhanh theo tên biến hoặc nút gợi ý sẵn (*Tiền*, *Chỉ số*, *Hảo cảm/Lust*, *Flag/CG*, *Vật phẩm*)
  - Quét đổi giá trị (*First / Next Scan*) hỗ trợ cả chỉ số mã hóa (`ObscuredInt` / `ReactiveProperty`) và tự phân biệt dữ liệu lưu được (`SAVEABLE DATA`) với hiển thị UI
  - Khóa giá trị (**Freeze**), sửa trực tiếp **File Save** (tự động sao lưu trước khi sửa) và **PlayerPrefs**
- **Trình Vá Hàm Assembly-CSharp / IL2CPP (Harmony) & Speedhack:** Vá trực tiếp hành vi hàm C# trong RAM cho cả Mono & IL2CPP (Chặn hàm `TakeDamage`/`SpendMoney`, Ép trả về `true`/`false`/số cố định cho `IsUnlocked`/`GetCost`, Nhân ×10 tham số/kết quả `GainMoney`/`AddExp`) kèm tua tốc độ game (`Time.timeScale` `0.25x–10x`) — không sửa file gốc và tự lưu theo từng game.
- **Cài / Khôi phục Unmosaic (`Alt + M`):** Nút **Cài Unmosaic / Khôi phục** 1 bấm cho cả Mono & IL2CPP (tự chạy ngầm vĩnh viễn không cần mở app, không sửa file gốc của game và hoàn tác bất kỳ lúc nào).
- **Phím tắt trong game:** `F8` mở bảng điều khiển nổi • `Alt + T` bật/tắt dịch • `Alt + M` bật/tắt Gỡ Mosaic • `Alt + R` quét lại UI màn hình

### Cách dùng nhanh (Không cần cài môi trường)
1. Tải file **`UniTrans-Studio-Portable.exe`** ở mục [**Releases**](https://github.com/ScarletCrusade/UniTrans/releases).
2. Bỏ vào một thư mục riêng (ví dụ `D:\UniTrans\`) rồi mở trực tiếp *(nếu Windows SmartScreen cảnh báo ở lần đầu, chọn **More info → Run anyway**)*.
3. Kéo thả file `Game.exe` của game Unity vào app, chọn bộ máy dịch (mặc định dùng ngay Google miễn phí) và bấm **Cài Plugin & Chạy**.

### Tự build từ mã nguồn (Cho lập trình viên)
Cần **Node.js 20+** và **.NET 8+ SDK**:
```powershell
npm --prefix apps/desktop install
npm run build:plugins
npm run build:desktop
npm run start          # Chạy app
npm run dist:exe       # Đóng gói file .exe độc lập vào thư mục release/
```

---

## License
Released under the [MIT License](LICENSE).
