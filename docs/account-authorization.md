# 帳號授權保存與操作

Hearthroom 可將使用者授予的 OAuth 憑證加密保存在本站資料庫，讓使用者在新設備登入同一個社群帳號後，恢復其他已連結的供應商授權。此功能需要明確啟用，預設不改變未設定的自架站。

## 保存什麼、能做什麼

| 資料 | 保存位置與用途 |
|---|---|
| 供應商與公開帳號的連結 | D1 的既有身分表，用來判斷帳號歸屬；停止授權不刪除歷史連結 |
| access / refresh token | D1 密文；Worker 依使用者同意的權限取得短期存取能力與自動換發 |
| 金鑰 | Worker secret `AUTH_KEYRING`，與資料庫分開管理，不放在版本庫或前端 |
| 本站 session | 瀏覽器只有 Secure、HttpOnly、SameSite=Lax、host-only cookie；D1 保存隨機值的雜湊 |
| 前端 access token | 只留記憶體，供編輯器及內嵌聊天呼叫供應商；不寫 localStorage |
| 暫存 OAuth 流程 | D1 加密保存 PKCE verifier 與待確認授權，10 分鐘後可清理 |

這是 token-mediating backend。供應商密碼不會交給本站，但有 Worker 執行權限及金鑰的營運者有能力解密被託管的憑證。瀏覽器同源 JavaScript 仍能使用短期 access token；不應宣稱所有 token 對前端不可見、只有唯讀權限或零洩漏風險。

權限仍以供應商同意頁為準。Arkolink 申請 `profile.read profile.write email.read role.read role.write chat.play referral`：包含身分／信箱、私有智慧體設定與 Lorebook 的讀取、設定寫入、會消耗 credits 的對話與推薦碼。`profile.write` 只用來把本站的顯示名稱寫回 Arkolink，當作使用者在本站這個應用裡的暱稱（改名時與登入發現不一致時各寫一次）；它不改使用者在其他應用的暱稱。舊授權沒有這一項時寫回會被拒，使用者重新授權後才補上。啟用前，Arkolink 上本站的固定客戶端必須先登記 `profile.write`，否則授權請求會因超出客戶端範圍被拒。

長期保留連結不等於永久有效 token。Arkolink 目前預設 access token 8 小時、refresh token 30 天滾動換發；由供應商配置決定，本站不覆寫期限。本站 session 有 30 天閒置及 180 天絕對上限。持續使用時由後端換發；被撤銷、長期未使用、或無法安全判斷 refresh 是否已消耗時，仍可能需要重新授權。

## 登出、停止授權與取消連結

- **登出本站**：刪除本設備的 site session；其他設備與已託管授權仍可使用。
- **停止某家授權**：本站先停止發出該份授權的 token，再通知供應商撤銷；連結與社群紀錄保留。撤銷尚未獲上游確認時，介面會說明正在重試，密文保留在撤銷工作中。
- **供應商 Console 撤銷應用**：由供應商阻止 API 存取；本站下次驗證／換發會要求重新授權。已在記憶體的 token 不會因此從瀏覽器遠端抹除，但供應商必須拒絕它。
- **身分解除連結**：既有永久連結規則不變；停止授權不是重置發布上限或刪除社群資料。

同源分頁以不含憑證的 storage event 同步登出／停止狀態，並重新載入以清除內嵌應用快取。禁用 localStorage 時沒有跨分頁通知，仍依靠伺服器 session/grant 檢查及供應商撤銷。各設備可能已持有 access token，因此上游撤銷失敗時，不能保證所有設備即刻失去直接 API 存取能力。

## 部署配置

先完成程式與 migration `0036_account_auth.sql`，再啟用：

| 名稱 | 值與用途 |
|---|---|
| `AUTH_ENABLED` | `true` 啟用；`paused` 安全暫停；未設定或 `false` 是原本的自架瀏覽器模式 |
| `AUTH_ALLOWED_ORIGINS` | 逗號分隔的完整 HTTPS origin；只列本站，不列卡片 sandbox／萬用網域 |
| `AUTH_KEYRING` | Secret，JSON 格式 `{"active":"key-id","keys":{"key-id":"<base64 encoded 32-byte random key>"}}`；此為格式，不是可用金鑰 |
| `AUTH_METRICS_SECRET` | 獨立 secret，供內部 metrics 驗證 |

缺配置／金鑰錯誤時 fail closed，不自動回到瀏覽器存放 refresh token。正式託管站的回滾使用 `paused`，保留 schema、keyring 與維護排程；不要改成 `false` 或移除設定。

Arkolink 需先有 token-family revoke 保留 application consent 的修正，再啟用本站：清理舊 grant 不得移除新 grant 在 Console 的管理入口。Console 的 application revoke 仍撤銷整個應用。

啟用後每個舊瀏覽器首次進站會清除原有 access/refresh/grant_client（含舊鏡像與各 provider 欄位），不把它們上傳。使用者需一次重新授權；授權前可閱讀五語保存說明。部署新程式本身不會自動啟用或搬移現有使用者 token。

## 金鑰輪替與維護

AES-256-GCM 的 AAD 綁定用途、供應商、帳號及不可重用的 generation。新授權、並行換發與撤銷工作皆受 generation 約束，舊工作不能刪除或覆蓋新授權。永久帳號合併與憑證保存使用同一個 D1 交易。

輪替先加入新 key、更新 `active`，保留所有仍被密文引用的舊 key。現階段沒有批次重加密工具；未確認所有舊密文已換代或清除前，不能刪舊 key。遺失 keyring 會使現存授權無法使用，也無法完成撤銷重試。

沿用每小時維護排程，每次最多清理 50 個過期流程並處理 50 個撤銷工作。撤銷失敗的密文保留至上游確認；過期本站 sessions 會刪除。監控工作積壓，若流量需要再增加專用排程。沒有供應商回應時，不承諾固定的上游撤銷完成時間。

`GET /internal/auth/metrics` 需 `Authorization: Bearer <AUTH_METRICS_SECRET>`；只輸出低基數 `hearthroom_auth_operations_total{operation,provider,outcome}`。查詢範例：

```promql
sum by (operation, outcome) (increase(hearthroom_auth_operations_total[15m]))
```

換發（認領、向供應商換、存檔）登記在 `waitUntil`，玩家中途斷線仍會跑完；同時到的請求最多等 2.5 秒拿新憑證，等不到才回 503。`operation="refresh",outcome="abandoned"` 是遇到認領超過 30 秒沒放掉、因此要求重新登入的請求數，正常應該幾乎不增加。不能確定舊的 refresh token 用掉沒有，所以不重送：

```promql
sum(increase(hearthroom_auth_operations_total{operation="refresh",outcome="abandoned"}[1d]))
```

`operation` 為固定操作名稱；不得放帳號、email、token、IP 或內容。排查撤銷積壓可讀 D1 的工作筆數與最早 `retry_at`，不要列出 payload。此類瀏覽器 session 與憑證保存端點不透過 MCP 匯出。

## 驗收邊界

自動測試使用合成 OAuth 回應與本機 D1，涵蓋帳號隔離、跨設備、state/CSRF、加密綁定、交易回滾、並行換發、取消／登出晚到回應及撤銷重試。上線前仍需正式供應商、可見桌面／手機瀏覽器、兩設備恢復與 Console 撤銷的驗收；本機測試不代表已部署。

## 官方線路換手與靜默登入

Migration `0079_route_handoffs.sql` 加入短期換手紀錄及本瀏覽器的線路 session 群組；`0080_route_handoff_receipts.sql` 保留已完成收據，改成每個來源 session 最多一個尚未完成的換手，兩份均須套用。官方來源直接讀 `android/routes.json`，且必須同時通過 `AUTH_ALLOWED_ORIGINS`／`AUTH_ADDITIONAL_ORIGINS`；不因萬用網域或 sandbox 路由而放寬。來源與目的站皆使用 HTTPS host-only cookie，沒有共用跨根網域 cookie。

已登入者由同源 POST `route-start` 帶 `{targetOrigin,returnTo}` 開始，目的站 GET `/auth/route/prepare` 設 HttpOnly browser nonce，再回原站 `/auth/route/issue#request=…`。原站頁面清除 fragment 後，同源 POST `route-issue` 帶 `{request}`；後端驗證原 session 與來源流程 cookie，回目的站 `/auth/route/complete#code=…`。目的頁面同樣先清 fragment，才 POST `route-redeem` 帶 `{code}`；後端驗目的 browser nonce，交易內單次建立 session 並消耗換手碼，回 `{ok:true,returnTo}`。三個 POST 均位於 `/v1/auth/`、須帶 `X-Hearthroom-Request: 1` 與同源 Origin。失敗碼 `auth_route_invalid`（400）代表失效／不匹配／已消耗，`auth_route_denied`（400）代表目標非可用官方 origin，未登入 start 回 `site_session_required`（401），CSRF 回 `auth_origin_denied`（403），依賴失效回 503；UI 不盲目重發。

整段換手限時 60 秒；D1 只存隨機值的 SHA-256，不存 OAuth token。兌換不呼叫 Arkolink，因此 Arkolink 不通時仍可換線路；session 沿用來源建立時間，不重置 180 天絕對期限。重放、並行、來源登出／逾期／會員改綁都不能再登入。UI 不可把碼、nonce 或 fragment 送分析／錯誤回報。

`session` 回應新增 `otherLines: string[]`，只列本瀏覽器經換手建立、仍有效的其他官方 HTTPS origin，順序跟官方 JSON 一致，不含目前線路。`logout` 的 `{allRoutes:true}` 登出這個換手群組，不影響其他設備；預設 `{}` 保留既有單線路登出語義，網站新對話框可預設勾選並明確傳 true。各線路獨立互動／靜默登入建立的 sessions 不會自行被認作同一群組。已在記憶體的 access token 不會被遠端抹除；既有期限與供應商撤銷規則仍適用。

`start` 的 `{silent:true}` 只加 `prompt=none`，保留 PKCE、state、scope、resource 與既有回呼。UI 應先以總預算 1.5 秒探測 Arkolink；不通就略過，禁止 iframe，並依產品頻率規範避免循環跳轉。Arkolink 必須先支援既有 consent 與 membership gate；這不是 Worker 單獨可完成的行為。`complete` 接收原 state 與允許的 `error`（`login_required|consent_required|interaction_required|account_selection_required`），僅原 silent flow 可單次結束，回 `{silent:true,authenticated:false,error,returnTo}`。成功回應另帶 `{silent:true,authenticated:true}`；Worker 再驗本地會員已存在，silent 不建立會員、不走加入／獎勵流程。沒有本地會員時拒絕登入，將取得的上游憑證排入撤銷，須由使用者按登入走互動加入流程。

沿用持久 counter `hearthroom_auth_operations_total` 與有驗證的 `/internal/auth/metrics`。新增 operation=`route-start|route-prepare|route-issue|route-redeem`、provider=`site`、outcome=`ok|denied|unavailable`；silent operation 的 outcome 為 `granted` 或上列固定拒絕碼。不輸出任何網域、會員、session 或換手碼作為標籤。這些瀏覽器端點不匯出至 MCP。

`AUTH_ROUTE_LIMIT` 為原生 rate-limit binding（namespace `6402`）：四個換手階段共用每個連線 IP、每個 Cloudflare 節點 120 次／60 秒的預算；屬平台的近似限流，不是全域精確配額。IP 只用作該 binding 的短期限流鍵，不進 D1、日誌或自訂指標。未提供連線 IP 的本機／自架請求共用 `unknown` 鍵。缺 binding 或 binding 不可用時 fail closed 回 `503 auth_route_limit_unavailable`，超限回 `429 auth_route_rate_limited`。限流、JSON 物件檢查與換手識別格式檢查先於持久 auth counter 執行；格式錯、過大 body、CSRF 拒絕與超限不增加 D1 auth 指標（平台本身仍可統計流量）。所有 auth POST 的不合法 JSON、null、陣列或純量 body 均回 `400 auth_input_invalid`。

Worker `AUTH_SILENT_ENABLED` 預設為 `false`，未明確設成 `true` 時，silent start 回 `503 auth_silent_not_enabled`，不註冊 client 或建立授權流程；互動登入不受影響。Arkolink 子單上線且獨立讀回通過前，網站開關與 Worker 開關都保持關閉。

prepare 的 `request` 識別仍在 query string：瀏覽器歷史、平台存取日誌、臨時 Tail 或 Logpush 可能保存它；no-store／no-referrer 不會移除平台存取日誌。它是 60 秒隨機流程識別，單靠它不能登入，仍須原站流程 cookie、來源 session 與目的 browser cookie，因此接受這項殘餘風險。禁止另加完整 URL／headers／body 日誌；部署者須核對 Workers Logs、Tail consumers 與 Logpush 的 URL 欄位／保存期，採最小必要保留。現有應用分析只記路由樣板，不寫 query。兩分頁同時開始時，後一次會取代尚未完成的前一次，前次可回 `auth_route_invalid`；已完成的收據保留至過期，不因新 start 被刪除，讓目的站登出仍能撤銷晚到的 session。
