# 我要第一名 幹｜手機版線上 PvP v2.0

這是升級版 4 人線上俯視角競技場遊戲，使用 Node.js + WebSocket。

## v2.0 新功能
- 管理員設定中心：全域最大玩家數、預設地圖、預設遊戲時間、預設復活、各武器傷害、全域武器掉落種類。
- 管理員密碼由伺服器環境變數 `ADMIN_PASSWORD` 驗證，不要把密碼寫進 GitHub 程式碼。
- 房主開房設定：房間人數上限、地圖、遊戲時間、復活開關、該房間的武器掉落種類。
- 新增「倉庫迷宮」地圖。
- 支援限時對戰；開啟復活時，玩家死亡後 3 秒重生，時間結束依擊倒數決定勝負。
- 保留手機橫向操作、個人混戰、2 對 2、撿武器、射擊、換彈、房間代碼。

## 更新 GitHub 現有專案
1. 解壓縮 ZIP。
2. 進入 `我要第一名幹_mobile_pvp` 資料夾。
3. 將 `index.html`、`server.js`、`package.json`、`README.md` 上傳到原本 GitHub repository 的根目錄，覆蓋同名舊檔。
4. Commit changes。Render 若已連接該 GitHub repository，會自動重新部署。

## 設定管理員密碼（必要）
1. 打開 Render Dashboard，進入 `mini-arena-game` Web Service。
2. 左側選 `Environment`。
3. 新增環境變數：Key 填 `ADMIN_PASSWORD`，Value 填你自己設定的高強度密碼。
4. 儲存並等待 Render 重新部署完成。
5. 開啟遊戲首頁 →「管理員設定中心」→ 輸入同一組密碼登入。

請勿把管理員密碼貼在聊天、GitHub 或公開畫面。若尚未設定環境變數，管理員登入會顯示提示。

## 本機測試
需要 Node.js 18 或更新版本。

```bash
npm install
# Windows PowerShell：$env:ADMIN_PASSWORD="請自行設定的密碼"
npm start
```

開啟 `http://localhost:3000`。

## Render 部署設定
- Runtime：Node
- Build Command：`npm install`
- Start Command：`npm start`
- 需支援 WebSocket。

## 設定儲存範圍與限制
- 管理員全域設定目前暫存在伺服器記憶體；Render 重新啟動、休眠後重啟或重新部署後，會回到程式預設值。若要永久保存，下一版需加入資料庫。
- 管理員全域設定只作為新房間的預設值；已建立的房間保留建立當下的設定，不會被中途改動。
- 目前是 MVP 測試版，尚未加入帳號系統、斷線重連、持久化戰績、完整反作弊與壓力測試。
