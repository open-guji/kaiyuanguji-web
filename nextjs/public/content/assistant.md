# 古籍整理平臺 (Guji Platform)

> 🚧 **項目正在積極開發中** — [GitHub 倉庫](https://github.com/open-guji/guji-platform)

古籍整理平臺是一個基於 VS Code 的一站式古籍數字化整理工具，覆蓋從資源採集、OCR 識別、文本校對到排版發佈的完整七階段流程。它將項目管理、自動化處理和協作編輯集成到一個統一的 IDE 插件中，讓古籍數字化工作變得高效而規範。

## 爲什麼需要這個平臺？

傳統古籍數字化流程涉及多個獨立工具和大量手工操作，效率低且容易出錯。古籍整理平臺將整個流程整合爲一個統一的工作臺，通過自動化和 AI 輔助大幅提升效率，同時保證數據的規範性和可追溯性。

## 七階段數字化流程

平臺實現了完整的古籍數字化管線，每個階段都有專門的可視化界面：

| 階段 | 名稱 | 說明 |
|:---:|------|------|
| 01 | **資源採集** | 從 CText、哈佛圖書館、Archive.org 等 14+ 站點下載文本和圖片資源 |
| 02 | **預處理** | 圖片增強、文本規範化、結構標準化 |
| 03 | **信息提取** | OCR 識別、TeX 文件生成、質量分析 |
| 04 | **校對** | 圖文對照的精細化校對，支持異體字處理 |
| 05 | **編輯** | 添加標點、註釋、翻譯 |
| 06 | **排版** | 現代版式排版，通過 LuaTeX 實現 100% 復原古籍版式 |
| 07 | **發佈** | 多格式導出與發佈 |

![項目儀表盤 — 七階段進度總覽](/images/platform/workflow.png)

## 核心功能

### 索引管理

採用三層層級模型：**著作 (Work) → 叢書 (Collection) → 單書 (Book)**，配合 Snowflake + Base58 算法生成唯一標識符。支持本地文件夾和 GitHub 在線同步兩種模式，內置索引瀏覽器，提供可視化檢索。

![索引瀏覽器](/images/platform/index-browser.png)

### 資源採集與下載管理

內置 14+ 網站適配器，支持從中國哲學書電子化計劃 (CText)、哈佛圖書館、Archive.org 等主流古籍資源站批量下載。下載管理器提供實時進度監控、暫停/恢復/重試功能，並能智能提取元數據。

![下載管理器](/images/platform/download-manager.png)

### 智能 OCR 與文本對齊

集成 `open-guji-cv` 圖像處理引擎（基於 PaddleOCR），實現三層精確對齊：

- **冊級對齊**：一冊 = 一個 TeX 文件 = 一組圖像
- **頁級對齊**：TeX 輸出頁精確匹配掃描頁
- **字級對齊**：每個字符的網格座標定位

通過 Merger 模塊將 OCR 結果與文本自動對齊，生成高質量的數字化 TeX 文件，並提供標題匹配率、細節覆蓋度等質量指標。

![信息提取與 OCR](/images/platform/extraction.png)

### 圖文對照校對

提供多版本比較和可視化 diff 查看器，支持 OCR 位置感知高亮。校對人員可以在掃描原圖和識別文本之間便捷切換，高效完成人工校驗和錯誤修正。

![圖文對照校對](/images/platform/proofread.png)

### AI 輔助

集成多種 AI 服務（Gemini / OpenAI / Ollama），用於：
- 元數據智能提取
- 自動斷句與標點
- 實體識別（人物、地點、書籍等）

支持本地部署的 Ollama 模型，無需聯網即可使用 AI 功能。

## 技術架構

| 層級 | 技術棧 |
|------|--------|
| **前端** | TypeScript + React 19 + VS Code Webview API |
| **後端處理** | Python 3.8+ (PaddleOCR, LuaTeX) |
| **UI 組件** | @vscode/webview-ui-toolkit + Tailwind CSS |
| **構建工具** | esbuild |
| **協作** | Git 版本控制 |

## 快速開始

### 環境要求

- VS Code 1.85.0+
- Python 3.8+
- Node.js 16+（開發時需要）

### 安裝

目前處於開發階段，可通過源碼安裝體驗：

```bash
git clone https://github.com/open-guji/guji-platform.git
cd guji-platform
npm install
pip install -e .
```

在 VS Code 中按 `F5` 即可啓動開發模式。

## 相關項目

| 項目 | 說明 |
|------|------|
| [book-index](https://github.com/open-guji/book-index) | 古籍索引數據倉庫 |
| [open-guji-cv](https://github.com/open-guji/open-guji-cv) | 古籍圖像處理與 OCR 工具包 |
| [luatex-cn](https://github.com/open-guji/luatex-cn) | LuaTeX 中文排版引擎 |

## 參與貢獻

項目採用 Apache 2.0 開源協議，歡迎參與貢獻！

- 🔗 [GitHub 倉庫](https://github.com/open-guji/guji-platform) — 正在開發中，歡迎 Star 和關注
- 📋 [Issues](https://github.com/open-guji/guji-platform/issues) — 提交 Bug 或功能建議
