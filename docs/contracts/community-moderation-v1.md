# HearthRoom 社群審核試作

2026-09-20。試作驗證完成後，owner 已授權發布。實際部署與正式讀回結果另記於發布紀錄；本功能不會自動提升任何現有帳號權限。

## 使用流程

HearthRoom 首頁與手機帳號選單統一使用「社群管理」入口，顯示目前帳號可處理的待辦總數／紅點。`/review` 是同一個工作台，分成卡片審核（首頁）、處置複核（`/review/cases`）、作品管理（`/review/cards`）、處理紀錄（`/review/history`）；卡片審核詳情仍在工作台內。卡片審核與處置複核各顯示自己的待辦數。舊 `/review/manage` 書籤轉到處置複核，保留語言、查詢與錨點。各功能使用同一份審核員資格，管理員專屬操作另驗權限。切換功能、登入身分或審核權限時清除舊選取、理由及未完成確認。

| 動作 | 生效方式 | 結果 |
| --- | --- | --- |
| 榜單除名 | 一位審核員送出即生效 | 從榜單、搜尋、推薦及公開作者列表退出；直接連結與公開遊玩保留 |
| 嚴重問題暫停 | 第一位立案立即暫停，第二位複核 | 停止本站公開頁、相關 API 與 immutable hosting 的公開遊玩授權；不刪作者原稿 |
| 提出異議 | 第二位提出異議 | 嚴重案件繼續暫停，由未參與的管理員裁決；既有除名爭議案保留舊規則 |
| 恢復曝光／公開 | 兩位不同審核員同意 | 恢復對應能力；公開恢復只放行案件所審的版本 |
| 改社群標籤 | 管理員直接操作並填理由 | 改社群呈現，不改作者原稿；來源同步不能覆蓋修正 |
| 補償曝光時間 | 管理員選日／週／月榜及時數 | 延長所選榜的資格窗口，不增加熱度、不改原始發布日；每次最多 720 小時 |

審核員不能處置自己的作品、重複投票或讀取未經年齡驗證的成人案件。管理員不能裁決自己已參與的爭議案。理由必填；提案、標籤與補償附操作識別，重試不重複生效。

2026-11-26 起，作品管理的「除名」沿用 `POST /v1/moderation/cases`，理由必填。`action: "delist"` 的新操作須帶 `confirmImmediateDelist: true`，舊頁面送出而缺少確認時回 409，請重新整理並確認。首次成功回 201，案件狀態為 `confirmed`，同一操作識別重試則讀回原案件。既有待複核提議留在佇列，審核員可照舊複核，也可在作品管理重新送出除名。重新送出時，舊待複核案結案並保留原理由與票決，新案件保存本次審核員、理由及生效時間。已有異議的案件繼續由獨立管理員裁決。部署時沒有批次處置。暫停與恢復維持表列規則。

## 版本與稽核

作品的公開審核結果與社群傳播限制分開存。限制以來源作品為鍵，撤銷登記再登記也不會消失。嚴重暫停立即使已核准的 hosting 版本回覆 revoked；新的內容審核通過也不能自行解除限制。

恢復公開時只放行案件版本，其餘先前核准版本保留停用紀錄。恢復案等待中若核准了更新的版本，舊恢復案自動結案，需對最新版重新立案。投票及裁決交易再原子核對版本，防止並行更新繞過檢查。誤判裁決駁回則撤銷該暫停案的版本限制。

案件保存立案時的公開介紹、標籤、開場內容及卡號／版本，第二位可在公開頁已暫停後查看。僅保留公開內容；作者私有指令與 Lorebook 等完整送審快照仍依既有契約在原審核結束後刪除。本版沒有新增能取回已刪私有快照的能力。舊登記資料若沒有獨立開場欄位，顯示既有公開搜尋文字。

案件、票決、裁決、標籤及補償均有持久紀錄；列表與工作台不回傳內部成員 ID。新增公開傳播快取 revision，處置後新請求不命中舊的內部邊緣快取；對外回應使用 no-store，成人／作者預覽仍保留 private。

## 權限與部署界線

`reviewers.role` 分 reviewer、manager、owner。既有審核員遷移後仍是 reviewer，不自動升權。這次提供角色檢查與管理員操作；招募、授權及撤銷的管理介面尚未包含在試作。首次 manager／owner 指派需另有明確授權及可稽核流程，不能直接把所有 reviewer 升級。

本版沿用既有的來源識別與相容 API。

部署前需要 migration `0025_community_moderation.sql`，再部署與之匹配的 Worker／前端。正式上線須遵守倉庫部署流程、完整測試、授權和正式站讀回。本機驗證不能替代實際 provider callback、正式權限及正式 D1 遷移的驗證。

## HTTP／MCP 決策

新增 `/v1/moderation/*` 是 HearthRoom 站務人員流程，使用社群成員／reviewer 權限，不適用目前面向作者的 provider MCP 與相關創作工具。本次不向 AI 創作客戶端新增停權能力。公開遊玩仍透過既有 hosting decision，HTTP／MCP 的 provider hosting 授權均讀同一份決策，未增加旁路。

## 可觀測性

`hearthroom_moderation_requests_total` 為持久累計 counter，標籤僅 `operation`（read、propose、vote、resolve、tags、compensation、staff）及 `outcome`（success、denied、error）。路由回應完成後依 HTTP 狀態記錄；記錄失敗只輸出固定訊息，不含成員、案件、內容或 token。`/metrics` 可讀回；例如 `sum by (operation, outcome) (rate(hearthroom_moderation_requests_total[5m]))`。正式監控抓取與告警尚未部署。

2026-09-20 導覽統整：僅調整既有前端工作台、五語名稱與待辦呈現，沒有新增 HTTP／MCP 能力或改變權限。可觀測性沿用既有 API 計數與部署資源讀回，不新增前端指標。

## 2026-09-22 精選卡管理

精選控制位於社群管理工作台的作品管理頁 `/review/cards`；具有精選資格的人在其他工作台分頁也可看到「精選卡管理」捷徑及名額。公開卡片頁只展示徽章。

資格沿用既有規則：有效 Hearthroom 審核員，且目前登入平台的 `/v1/review/me` 回覆 `featured.admin=true`。Arkolink 由 Hearthroom 應用的 `app.owner`／`app.admin` 身分判斷。一般審核員不顯示控制；不同平台的卡片不使用目前平台的管理權限。沒有自動升權或變更返點規則。

`GET /v1/moderation/cards` 與詳情的 card projection 增加 `provider` 和 `featured`，來自同一張卡片的持久狀態。標記／取消沿用 `POST /v1/review/cards/:id/featured`；Provider 再次驗證管理權限、卡片資格與配額。前端兩個方向均確認對象與效果，成功後重新讀取卡片與配額；失敗、登出、切換帳號及過期回應不保留舊管理資格。

HTTP／MCP：本次修正既有社群站務介面，沿用上述不適用作者 MCP 的決策；Provider API、MCP 及返點結算均未修改。

可觀測性：Worker 只擴充既有管理讀取 projection，不增加寫入路徑或權限分支。沿用 `hearthroom_moderation_requests_total{operation="read",outcome="success"}` 和現有 featured 寫入路徑；不新增沒有額外診斷價值的計數器。發布以 CI、正式靜態資源、唯讀權限回應與 `/metrics` 驗證。

## 2026-12-02 分級更正與重新審核

真人審核員可從作品管理更正已發布、自己以外的卡片。審核詳情只在待審單由本人有效領取時顯示調整入口。呼叫 `POST /v1/moderation/cards/:id/rating` 時，詳情多帶 `reviewId`、`claimGeneration`。Worker 在寫入當下核對領取、卡片與年齡條件。作品管理保留原有 URL 與操作識別。已有 R18 分級或要設成 R18 的作品需要驗齡。升為 R18 時，受影響的普通待審單會放回未驗齡審核員的領取，防止舊頁繼續定案。改判單沿用改判發起人與接手規則。

更正同時寫入卡片分級、上架版本、分級下限和稽核。低於下限的待審單與保存版本一併提級，問卷原答保留。重試相同操作識別會讀回原本結果。作者可以在編輯器讀到分級下限；更正與下限變更會通知已上架作品的作者。

`POST /v1/moderation/cards/:id/reopen` 對已發布的舊同步卡也能開重審單，理由必填。舊卡的待審副本凍結當時的公開名稱、介紹、封面及標籤。匿名開場只有公開指紋吻合才納入。新發布版本或公開指紋變更會作廢對應舊單並清掉副本。舊同步卡可以更正分級或維持通過。停止公開走既有暫停公開傳播流程。

兩項操作限站務內部，作者 MCP 與公開 CLI 不適用。`/metrics` 可讀 `hearthroom_rating_correction_total{operation="correct",outcome=…}` 的 applied、unchanged、denied、conflict、error，以及 `hearthroom_review_reopens_total{operation="open_public",outcome="success"}`。重審失敗沿用 operation=open 的 denied、conflict、error。兩個 counter 的標籤均不含卡片或成員識別。

### 重審標籤與原作

`POST /v1/review/:id/tags` 對已領取的託管卡及舊同步卡重審單接受目前的領取憑據 `generation`，暫存送來的欄位。略過的欄位保留原暫存值。詳情 API 的 `card` 帶暫存投影、目前公開值 `publicTags`、`publicFandom`、`publicFandomId` 與逐欄鎖定旗標 `tagsLocked`、`fandomLocked`。管理員覆蓋優先，試圖變更已覆蓋的值回 `409 review_reopen_metadata_locked`。

「維持通過」在定案交易內確認同一公開版本仍有效，再套用有變動的欄位及搜尋投影。公開版本已變時回 `409 review_reopen_stale`。駁回、撤銷及失效會清除暫存。套用時各變更欄寫一筆 `moderation_events`，卡片與審核單身分不進指標。作者 MCP 與公開 CLI 不適用，因為這是站務審核員的內部操作。正式讀回可查 `/metrics` 的 `hearthroom_review_reopens_total{operation="keep_metadata",outcome="success"}`，有實際套用才遞增。

## 已上架作品處置通知

已上架作品的有效暫停、榜單除名、恢復、人工分級／封面／公開欄位更正與補時，使用同一個五語站內通知。通知包含處置、本次可給作者的理由與可行的修改／申訴方式，連到作者編輯頁。已上架作品的作者從有效 `suspend` 案件看下架原因。暫停後先改稿並經 Discord 複核，解除限制後才從編輯頁送審。

本站處置與通知證據同交易寫入。案件複核及重送讀原有事件，不重複發送。投訴結案仍通知投訴人。作者已收到審核定案結果時，不另外產生處置通知。站務處置放入作者站內收件匣，不由瀏覽器推播或 Discord 私訊送出。通知保留期限沿用站內通知，處置去重鍵不隨通知刪除。

Provider 同租戶的私有回呼為 `POST /internal/provider/moderation-webhook`。啟用前將既有 Provider endpoint 的簽章密鑰存入 Worker secret `PROVIDER_MODERATION_WEBHOOK_SECRET`；密鑰須從部署端的安全管道傳遞。驗證原始請求的 `Harbor-Signature`（HMAC-SHA256、5 分鐘時窗）與 `Harbor-Event-Id`，只收 `role.taken_down`、`role.restored` 的已上架作品。同一租戶已有使用中的 endpoint 時，由該端點轉送原始本體及驗證標頭。若端點空閒，由發布配置並使用其簽章密鑰。無須改 Provider 的事件結構或命令。

MCP／公開 Open API 不適用，作者與 AI 客戶端沒有呼叫站務處置或 Provider 回呼的權限。`hearthroom_card_moderation_notices_total` 以 `action` 及 `outcome=delivered|no_recipient` 記錄落盤結果。`hearthroom_card_moderation_webhooks_total` 以 `operation=receive` 和有界結果記錄接收。正式讀回核對 `sum by(action,outcome)(increase(hearthroom_card_moderation_notices_total[15m]))`、Provider 投遞結果與測試作者的站內通知。
