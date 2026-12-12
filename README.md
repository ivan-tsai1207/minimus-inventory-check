# MINIMUS 手機庫存盤點

登入後從「庫存盤點」開始台灣全倉盤點。「活動用貨」按活動名稱和日期管理各場的來貨、取用與歸還，每場可獨立匯出 Excel。

## 在 Mac 試操作

使用 Node.js 24 執行下列指令。示範站啟動後，終端機會顯示本機網址和測試帳密。

```sh
npm ci
npm run preview:local
```

示範商品可用 `DEMO-001` 手動辨識。結束示範時按 Ctrl+C。每次啟動都使用新的虛構商品及暫存資料庫。

## 在 Mac 重開已保存的庫存

從專案資料夾執行以下指令，即可繼續使用這台 Mac 上已匯入的庫存和盤點進度。

```sh
npm run inventory:local -- --data-dir .local-inventory/warehouse
```

開啟 [本機庫存盤點](http://127.0.0.1:60213/inventory)。登入資料保存在 `.local-inventory/warehouse/credentials.json`。備份時先關閉服務，再備份整個 `.local-inventory` 資料夾。

## 現場流程

1. 管理員或主管載入 Google Sheets，或上傳 Excel／CSV。核對分頁、商品欄位、數量來源、商品預覽及台灣時間後建立盤點。
2. 以後鏡頭對準一張吊牌，待辨識後移開。核對最近商品的 ID、規格和已儲存數量。斷線時依畫面提示核對。沒找到的庫存須明確確認為零。
3. 全倉核對完畢後完成盤點，可在「盤點紀錄」查看操作紀錄及匯出。
4. 有活動時，管理員或主管在「活動用貨」選「新增活動」，填名稱與日期。進入該場次登記來貨、台灣實際取用和寄還數量，結束後封存。原場次沿用日本來貨 19 件的核對目標；新場次按各自的實際件數登記。
5. 各場活動可按「開始活動盤點」，用後鏡頭逐件掃碼，核對現場和仍在台灣的活動貨品。清單顯示開始盤點時的帳面數、實盤數與差異。完成前確認未掃到的品項是否為零。活動 Excel 會包含該場目前或最近完成的盤點。

已配對正面照的商品會在「最近辨識」與盤點清單顯示縮圖。點照片可放大核對款式與顏色，關閉後繼續掃碼。只想看商品時，可在「搜尋商品」輸入完整吊牌條碼，查看照片不影響數量。

日常盤點的「修改數量或備註」及活動盤點的「修改實盤」都可選「恢復未盤點」。確認後只撤銷該品項本輪的實盤件數，操作會記入紀錄。

## 測試及審查

```sh
npm test
npm run lint
npm run test:mobile
```

手機流程測試需要本機 Chrome，可用 `CHROME_PATH` 指定執行檔。以 Safari 的 WebKit 引擎測試可使用以下指令。

```sh
npx playwright-core install webkit
TEST_ENGINE=webkit npm run test:mobile
```

測試會啟動暫存 PostgreSQL 相容資料庫、本機測試登入服務及網站，以模擬吊牌影像驗證實際解碼、斷線重開、數量、歸還及 Excel。單元測試同時檢查舊盤點資料遷移、重送、權限和歷史唯讀。

## 測試環境與發布

### 正式發布順序

1. 用 `git push` 將預定發布的提交推到 GitHub 專案分支，並用 `git ls-remote origin refs/heads/<分支名稱>` 確認遠端提交 SHA 與預定發布的版本一致。
2. 針對該 SHA 執行建置、測試及本次變更需要的驗收。若有修正，先把新提交推到 GitHub，再驗證新版本。
3. 驗證通過後，才套用該提交所需的正式資料庫遷移，並將同一個 SHA 的網站部署至 Vercel 正式站。發布後記錄 GitHub 提交連結與正式網址，方便核對。

### 測試環境設定

在獨立的 HTTPS 測試環境，依 `.env.local.example` 填入該環境的 Supabase 連線，設定一位可登入並在 `members` 中啟用的測試帳號。全新空白測試庫先使用 `supabase/schema.sql` 建立舊版基線。已存在的資料庫須先比對結構與既有遷移紀錄，再依序套用尚未執行的檔案。

1. `supabase/migrations/2026121201_warehouse.sql` 增加盤點快照、儲存核對與寫入權限。
2. `supabase/migrations/2026121202_popup.sql` 增加本次活動品項、移動及歸還紀錄。
3. `supabase/migrations/2026121203_events.sql` 將原活動保留為第一場，依場次分開保存品項、移動、歸還計畫與封存狀態。
4. `supabase/migrations/2026121204_product_photos.sql` 依完整商品 ID 保存已核對的照片對應。商品原圖與私有匯入檔保存在版本庫以外，網站透過啟用成員的登入權限提供縮圖。
5. `supabase/migrations/2026121205_event_counts.sql` 保存各場活動的盤點快照、實盤件數與進度。盤點結果獨立於來貨、移動與歸還台帳。
6. `supabase/migrations/2026121206_restore_uncounted.sql` 支援兩種盤點的單品恢復未盤點、版本檢查與操作紀錄。

正式發布前先在測試庫驗證遷移及備份還原。請 Claude 檢查同一提交，並以實體 iPhone Safari、真實吊牌驗收同款五件、交錯掃碼、斷線重開、拒絕鏡頭、鎖屏與切換 App，記錄型號及 iOS 版本。確認後再遷移正式庫並發布相符的網站版本。
