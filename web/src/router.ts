import { adultTagsVisible } from "@/lib/adult-consent";
import { selectedTags } from "@/lib/discovery";
import { isAdultTag } from "../../shared/tag-catalog";
import { nextTick } from "vue";
import FeatureGate from "./components/FeatureGate.vue";
import EditorEntry from "./components/EditorEntry.vue";
import { boardScrollPosition } from "./lib/board-memory";
import { whenScrollable } from "./lib/scroll-restore";
import { stageSite } from "@stage-site";
import { createRouter, createWebHistory, START_LOCATION, type LocationQuery, type RouteLocationNormalized, type RouteRecordRaw } from "vue-router";
import { LOCALE_CODES, SOURCE_LOCALE, activateLocale, loadLocale, detectLocale, i18n, loadComponentsMessages, pageTitle, updateHreflang } from "./lib/i18n";
import { useSession } from "./lib/session";
import { signedInGuess, signedInHint } from "./lib/signin-hint";
import { can } from "./lib/provider";
import { xmasSwitch } from "./lib/pass";
import { updateMarkdownTwin } from "./lib/markdown-twin";
import { goingToDevice } from "./lib/device-page";
import { isDeviceHost, isPlayOnlyHost, mainSiteLinks } from "./lib/site";
import { setSurface } from "./lib/track";
import { ga4PageView } from "./lib/ga4";
import { captureGa4Source } from "./lib/ga4-attribution";
import { notePromoPost } from "./lib/promo-post";
import { campaignShareFromQuery, noteArrivalWithShareRef, noteCampaignShare, refFromQuery, rememberShareRef, noteShareOpen } from "./lib/share-ref";
import { rememberAndroidAppLaunch } from "./lib/route-lines";
import { LEGACY_SETTINGS_HASH, isSettingsSection } from "./lib/settings-sections";

/**
 * 語言放在網址路徑裡，分享連結與搜尋引擎都以網址前綴為準。
 *
 * 這是個靠分享與搜尋被發現的社群站：連結要能帶著語言傳給別人，搜尋引擎要能把
 * 每個語言各自收錄（配 hreflang）。帶語言前綴的網址（/en/...、/zh-Hans/...）一律照前綴走，
 * 別人打開你分享的連結看到的就是那個語言，Google 也能收錄各語言版本。
 *
 * 預設語言不帶前綴（/ 而不是 /zh-Hant/），其餘是 /en/、/ja/⋯⋯
 * 使用者主動切換語言時另外記在 localStorage，下次從沒帶前綴的網址進站時先看記住的選擇，
 * 沒有才看瀏覽器語言；自動偵測結果不寫入 localStorage。
 */
import BoardPage from "./pages/BoardPage.vue";
import RootPage from "./pages/RootPage.vue";
import { LANDING_AT_ROOT } from "../../shared/landing-switch";

const PREFIXED = LOCALE_CODES.filter((c) => c !== SOURCE_LOCALE);

/**
 * 根網址的路由（shared/landing-switch.ts）。關著時 `/` 就是榜單，跟分流之前一模一樣；
 * 打開後 `/` 交給 RootPage 依訪客／會員分流，榜單另有 `/discover`。
 */
export function rootRoutes(on: boolean): RouteRecordRaw[] {
  if (!on) return [{ path: "", component: BoardPage, meta: { board: true } }];
  return [
    { path: "", component: RootPage, meta: { board: true, root: true } },
    { path: "discover", component: BoardPage, meta: { board: true } },
  ];
}

const pages: RouteRecordRaw[] = [
  // 首頁直接打包進主程式：它是大多數人的第一頁。拆成一包的話，冷開要等主程式跑完才去抓
  // 九個小檔（合計約 15 KB），實測白白多一波 0.57 s（2026-09-26）。
  ...rootRoutes(LANDING_AT_ROOT),
  { path: "search", component: () => import("./pages/SearchPage.vue"), meta: { search: true } },
  // 介紹頁預覽（2026-12-11 landing-page）：任何人都能開，伺服器回 noindex，站上沒有入口
  { path: "about", component: () => import("./pages/LandingPage.vue"), meta: { landing: true, petAway: true } },
  { path: "cards/:id", component: () => import("./pages/CardPage.vue") },
  { path: "cards/:id/import", component: () => import("./pages/CardImportPage.vue"), meta: { auth: true, petAway: true } },
  // 遊戲專區（任務 2026-12-14-game-zone-frontend，spec 2026-12-14-game-mode-design §5）：打包時 FEATURES.games 允許，
  // 再由伺服器依測試分組決定這個人看不看得到（lib/features.ts）。FeatureGate 對非成員畫一般的找不到頁，網址不變。
  { path: "games", component: FeatureGate, meta: { feature: "games", page: () => import("./pages/GamesPage.vue"), keepScrollOnQuery: true } },
  // 組件庫：做卡用的組件，所有人（含沒登入）都能看，不跟遊戲專區的開關走（任務 2026-12-24-component-library-entry）。
  // componentsMessages：文案另包一份，守衛先載好才畫。源的頁面要排在組件頁之前比對；gh 開頭的是使用者自己加的其他源（用倉庫定址，代號不是全站唯一）。
  { path: "components", component: () => import("./pages/ComponentsPage.vue"), meta: { componentsMessages: true, keepScrollOnQuery: true } },
  { path: "components/sources/:source(official|community)", component: () => import("./pages/SourcePage.vue"), meta: { componentsMessages: true } },
  { path: "components/sources/gh/:owner/:repo", component: () => import("./pages/SourcePage.vue"), meta: { componentsMessages: true } },
  { path: "components/gh/:owner/:repo/:name", component: () => import("./pages/ComponentPage.vue"), meta: { componentsMessages: true } },
  { path: "components/:source(official|community)/:name", component: () => import("./pages/ComponentPage.vue"), meta: { componentsMessages: true } },
  // 搬家前的網址（伺服器也會轉，這條接站內舊連結與離線殼）
  { path: "games/components/:rest(.*)*", redirect: (to) => ({ path: withLocale(["/components", ...[to.params.rest ?? []].flat().filter(Boolean)].join("/"), localeOf(to)), query: to.query, hash: to.hash }) },
  // 卡片賽事（預覽）：跟遊戲專區同一道門。入口、頁名都不給非成員，他們打這個網址跟亂打的一樣
  { path: "events", component: FeatureGate, meta: { feature: "events", page: () => import("./pages/EventsPage.vue"), keepScrollOnQuery: true } },
  // 聯機房間的邀請頁：朋友點連結進來的第一頁。沒登入先登入再回來；進房就是去遊玩頁，所以要有舞台才有這一頁
  ...(stageSite ? [{ path: "r/:code", component: FeatureGate, meta: { auth: true, feature: "rooms", page: () => import("./pages/RoomInviteEntry.vue"), petAway: true, oneScreen: true } }] : []),
  ...(stageSite ? [{ path: "cards/:roleId/edit", component: EditorEntry, meta: { auth: true, feature: "editor", workspace: true, petAway: true } }] : []),
  // 卡片工坊：一個擴充的詳情（可分享，跟卡片頁一樣不必登入就看得到）
  { path: "workshops/:id", component: () => import("./pages/ExtensionPage.vue"), meta: { petQuietOnPhone: true } },
  { path: "authors/:handle", component: () => import("./pages/AuthorPage.vue") },
  // 作者的全部徽章（唯讀）：和自己的徽章頁同一個元件，看 :handle 決定模式
  { path: "authors/:handle/badges", component: () => import("./pages/BadgesPage.vue") },
  // 成就榜：排的是作者與成員，不是角色卡，所以不放在首頁榜單分頁裡
  { path: "achievements", component: () => import("./pages/AchievementsPage.vue") },
  { path: "library", component: () => import("./pages/LibraryPage.vue"), meta: { auth: true } },
  { path: "me/badges", component: () => import("./pages/BadgesPage.vue"), meta: { auth: true } },
  { path: "me/community", component: () => import("./pages/CommunityPage.vue"), meta: { auth: true } },
  // 外觀（衣櫃）：六類裝扮換上與預覽；入口在個人頁「編輯外觀」與頭像選單
  { path: "style", component: () => import("./pages/StylePage.vue"), meta: { auth: true } },
  // 聖誕通行證：活動沒開時頁面自己回首頁（伺服器 404 為準）
  { path: "pass", component: () => import("./pages/PassPage.vue"), meta: { auth: true, xmas2026: true } },
  { path: "2026", component: () => import("./pages/YearReportPage.vue"), meta: { auth: true, xmas2026: true, bare: true } },
  { path: "me/notifications", component: () => import("./pages/NotificationsPage.vue"), meta: { auth: true } },
  { path: "me/referral", component: () => import("./pages/ReferralPage.vue"), meta: { auth: true } },
  // 我的預設：私人資產的管理頁。哪張卡用哪個預設在遊玩畫布裡選，不在這裡
  { path: "me/presets", component: () => import("./pages/PresetListPage.vue"), meta: { auth: true, feature: "presets" } },
  // 匯入報告每一列左邊都有核取方塊，桌寵會蓋到：這一頁讓它退場
  { path: "me/presets/import", component: () => import("./pages/PresetImportPage.vue"), meta: { auth: true, feature: "presets", petAway: true } },
  // new 與既有預設共用一條：建好後換網址時元件沿用，離開前的確認跟著走（import 是靜態路徑，排在前面）
  { path: "me/presets/:presetId", component: () => import("./pages/PresetEditorPage.vue"), meta: { auth: true, feature: "presets", petAway: true } },
  // 長期指令組：只管組本身；哪張卡的新存檔自動帶上哪一組在遊玩畫布選。畫布的「管理指令組」連到這裡
  { path: "me/instructions", component: () => import("./pages/InstructionSetsPage.vue"), meta: { auth: true, feature: "instructions" } },
  // 預設庫（PM 2026-10-30 資訊架構）：唯一的瀏覽處。熱門＋全部預設，篩選與排序記在網址上
  { path: "presets/library", component: () => import("./pages/PresetLibraryHomePage.vue"), meta: { auth: true, feature: "presets" } },
  // 一份公開預設的詳情（唯讀）：預設庫、喜愛與用過、畫布選擇器、分享出去的連結都到這裡。library 是靜態路徑，排在前面
  { path: "presets/:presetId", component: () => import("./pages/PresetLibraryPage.vue"), meta: { auth: true, feature: "presets" } },
  // 舊網址（2026-10-30 之前的詳情連結）轉到新的詳情頁
  { path: "preset-library/:presetId", redirect: (to) => ({ path: withLocale(`/presets/${String(to.params.presetId)}`, localeOf(to)), query: to.query, hash: to.hash }) },
  // 舊的「我的分享申請」：現在是活動中心的「我參加的」頁籤。通知與舊書籤還指著這裡
  { path: "me/campaign", redirect: (to) => ({ path: withLocale("/campaigns", localeOf(to)), query: { ...to.query, tab: "mine" }, hash: to.hash }) },
  { path: "me", component: () => import("./pages/MePage.vue"), meta: { auth: true, keepScrollOnQuery: true } },
  { path: "login", component: () => import("./pages/LoginPage.vue"), meta: { adultLogin: "login" } },
  // optimisticAuth：這個瀏覽器上次是登入的，就先開頁（畫上次那份）、身分在背景確認（見下面的守衛）
  { path: "mine", component: () => import("./pages/MyCardsPage.vue"), meta: { auth: true, optimisticAuth: true, petQuietOnPhone: true } },
  { path: "mine/reports", component: () => import("./pages/MyCardsPage.vue"), meta: { auth: true, optimisticAuth: true, petQuietOnPhone: true } },
  // petQuietOnPhone：手機上桌寵進來不說招呼，泡泡才不會蓋住第一張理由卡（審卡 V2 視覺簽核）
  { path: 'mine/reviews/:id',component:()=>import('./pages/AuthorReviewResultPage.vue'),meta:{auth:true,petQuietOnPhone:true}},
  // 建立與編輯擴充是同一頁（new 帶 ?card=）
  ...(stageSite ? [{ path: "mine/workshops/new", component: stageSite.loadWorkshopEditor, meta: { auth: true, petAway: true } }] : []),
  ...(stageSite ? [{ path: "mine/workshops/:id/edit", component: stageSite.loadWorkshopEditor, meta: { auth: true, petAway: true } }] : []),
  // 舊的原作者擴充管理頁（工坊 v2 拿掉）：通知與舊書籤還指著這裡，轉到那張卡的編輯頁（網址上的 cardId 是本站卡號，編輯頁收卡號）
  { path: "mine/cards/:cardId/workshop", redirect: (to) => ({ path: withLocale(`/cards/${encodeURIComponent(String(to.params.cardId))}/edit`, localeOf(to)), query: to.query, hash: to.hash }) },
  // 建立與編輯是同一頁：差別只有有沒有 roleId。
  ...(stageSite ? [{ path: "create", component: EditorEntry, meta: { auth: true, feature: "editor", workspace: true, petAway: true } }] : []),
  { path: "wallet", component: () => import("./pages/WalletPage.vue"), meta: { auth: true, petQuiet: true } },
  // 簽到相關頁：手機上桌寵不說話，泡泡會壓在軌道與里程碑上（ui.md §6.13）
  // petAway：這一頁的蘇綺是頁面插圖，桌寵整頁退場（美術總監最終 r1 H1）
  { path: "checkin", component: () => import("./pages/CheckinPage.vue"), meta: { auth: true, petAway: true, ownAuthNotice: true } },
  // 機率公告不必登入：從舞台、簽到頁、錢包都連得到（ui.md §8）
  // 機率公告頁已拿掉（owner 2026-10-20：簽到免費，不是花錢開箱）；舊網址轉回簽到頁
  { path: "checkin/odds", redirect: (to) => ({ path: `${to.params.locale ? `/${String(to.params.locale)}` : ""}/checkin` }) },
  { path: "go/topup", component: () => import("./pages/GoPlanPage.vue"), meta: { bare: true } },
  { path: "go/plan", component: () => import("./pages/GoPlanPage.vue"), meta: { bare: true } },
  // 我的資源：作者的素材圖庫（上游圖床），拿網址寫進正則規則用
  { path: "resources", component: () => import("./pages/ResourcesPage.vue"), meta: { auth: true, feature: "library" } },
  // 生圖：首頁導覽的第四頁（owner 2026-10-31）。結果先進快取區，挑了才存。
  { path: "studio", component: () => import("./pages/StudioPage.vue"), meta: { auth: true } },
  // 使用者設定：/settings 是列表（桌機右邊預設第一區），/settings/<區> 是各區。同一條記錄，換區不重新掛載頁面
  { path: "settings/:section?", component: () => import("./pages/SettingsPage.vue"), meta: { auth: true, settings: true } },
  { path: "developers", component: () => import("./pages/DevelopersPage.vue") },
  // 舞台 API：總覽與各主題同一個元件，換主題不重新掛載（目錄與搜尋留在原處）
  // readingNotice：整頁都是要讀和複製的程式碼，看板娘與安裝提示都不出來
  { path: "developers/stage", component: () => import("./pages/StageDocsPage.vue"), meta: { petAway: true, readingNotice: true } },
  { path: "developers/stage/:topic", component: () => import("./pages/StageDocsPage.vue"), meta: { petAway: true, readingNotice: true } },
  { path: "download", component: () => import("./pages/DownloadPage.vue") },
  { path: "guide", component: () => import("./pages/GuidePage.vue") },
  { path: "privacy", component: () => import("./pages/PrivacyPage.vue"), meta: { petAway: true, readingNotice: true } },
  // 多人房間的 AI 積分說明：由房間面板連過來，不擋登入也不看測試分組
  { path: "room-credits", component: () => import("./pages/RoomCreditsPage.vue"), meta: { petAway: true, readingNotice: true } },
  { path: "updates", component: () => import("./pages/UpdatesPage.vue") },
  // 官方部落格：/blog 全部、/blog/<欄目>、/blog/<欄目>/<文章>。/blog/p/<id> 是短網址，問到正式網址就換過去，問不到是 404。
  // 分組頁 /blog/g/<分組>：放在 blog/:column? 前面，不然 g 會被當成欄目
  { path: "blog/g/:group", component: () => import("./pages/BlogListPage.vue") },
  { path: "blog/:column?", component: () => import("./pages/BlogListPage.vue") },
  {
    path: "blog/p/:id", component: () => import("./pages/NotFoundPage.vue"),
    beforeEnter: async (to) => {
      try {
        const { resolveShortLink } = await import("./lib/blog");
        const { column, slug,locale:contentLocale } = await resolveShortLink(String(to.params.id));
        return { path: withLocale(`/blog/${column}/${slug}`, contentLocale ?? localeOf(to)), query: to.query, hash: to.hash, replace: true };
      } catch {
        return true;
      }
    },
  },
  { path: "blog/:column/:slug", component: () => import("./pages/BlogPostPage.vue") },
  // 分享獎勵活動頁：訪客看得到規則，申請要登入（頁內提示，登入後帶回原頁；?s= 進站時已記下並從網址拿掉）
  // petQuietOnPhone：手機上桌寵進來不說招呼，泡泡才不會蓋住「登入／註冊」與「複製連結」
  { path: "campaign/:slug", component: () => import("./pages/CampaignPage.vue"), meta: { petQuietOnPhone: true } },
  // 活動中心：全部活動照階段分頁籤，加上自己的申請（?tab=mine，那一格自己請人登入）
  { path: "campaigns", component: () => import("./pages/CampaignsPage.vue") },
  // 站內玩卡：舞台整頁接管（bare = 不套站台頁首頁尾）。遊客進得來、看得到開場，送出時才請他登入
  // （owner 2026-10-10，見 PlayPage）；續玩、審核、作者試玩由 PlayPage 自己要求登入。
  ...(stageSite ? [{ path: "play/:roleId", component: stageSite.loadPlay, meta: { bare: true, preloadStage: true } }] : []),
  // 社群管理共用工作台；資格與個別操作的權限由服務端檢查。
  {
    path: "review", component: () => import("./pages/CommunityManagementLayout.vue"), meta: { auth: true },
    children: [
      // petQuietOnPhone：手機上桌寵進來不說招呼，泡泡才不會蓋住第一列的按鈕（2026-11-02 體檢 R8）
      { path: "", component: () => import("./pages/ReviewQueuePage.vue"), meta: { managementTab: "reviews", petQuietOnPhone: true } },
      // 審卡 V2：更新與不受理清單各自一個網址（要在 :id 之前，不然會被當成審核編號）
      { path: "manual", component: () => import("./pages/ReviewQueuePage.vue"), meta: { managementTab: "reviews", petQuietOnPhone: true, reviewTab: "manual" } },
      { path: "entries", component: FeatureGate, meta: { feature: "events", page: () => import("./pages/ReviewQueuePage.vue"), managementTab: "reviews", petQuietOnPhone: true, reviewTab: "entries" } },
      { path: "updates", component: () => import("./pages/ReviewQueuePage.vue"), meta: { managementTab: "reviews", petQuietOnPhone: true, reviewTab: "updates" } },
      { path: "dropped", component: () => import("./pages/ReviewDroppedPage.vue"), meta: { managementTab: "reviews", petQuietOnPhone: true } },
      // 遊戲投稿併回一般卡片審核（2026-12-16）：舊的遊戲佇列網址回審核清單；卡號對不到送審單。要在 :id 之前
      { path: "games", redirect: (to) => ({ path: withLocale("/review", localeOf(to)) }) },
      { path: "games/:cardId", redirect: (to) => ({ path: withLocale("/review", localeOf(to)) }) },
      { path: "cases", component: () => import("./pages/ModerationPage.vue"), meta: { managementTab: "cases", petQuiet: true } },
      { path: "cards", component: () => import("./pages/ModerationPage.vue"), meta: { managementTab: "cards", petQuiet: true } },
      { path: "card-reports", component: () => import("./pages/ReviewCardReportsPage.vue"), meta: { managementTab: "reports", petQuiet: true } },
      // 聯機房間的檢舉：站方審核不受 rooms 開關限制（開關關掉後，還沒處理的案件仍要結），權限由服務端判
      { path: "rooms", component: () => import("./pages/ReviewRoomReportsPage.vue"), meta: { managementTab: "roomReports", petQuiet: true } },
      { path: "history", component: () => import("./pages/ModerationPage.vue"), meta: { managementTab: "history", petQuiet: true } },
      {path:'decisions',component:()=>import('./pages/ReviewDecisionsPage.vue'),meta:{managementTab:'reviews',petQuietOnPhone:true}},
      // 審核統計（審卡 V2，管理員）：要在 :id 之前，不然 stats 會被當成審核編號
      { path: "stats", component: () => import("./pages/ReviewStatsPage.vue"), meta: { managementTab: "reviewStats" } },
      // AI 分歧仲裁（AI 審卡影子模式，管理員）：清單、報表、單筆。都要在 :id 之前，report 也要在 :suggestionId 之前
      { path: "ai", component: () => import("./pages/ReviewAiListPage.vue"), meta: { managementTab: "aiReview", aiReviewSub: "list" } },
      { path: "ai/report", component: () => import("./pages/ReviewAiReportPage.vue"), meta: { managementTab: "aiReview", aiReviewSub: "report" } },
      { path: "ai/:suggestionId", component: () => import("./pages/ReviewAiItemPage.vue"), meta: { managementTab: "aiReview", aiReviewSub: "list" } },
      // 成員：補充包、活動徽章這類「發給人」的工具；分頁只給 manager/owner 看，權限仍由服務端判
      { path: "members", component: () => import("./pages/MembersPage.vue"), meta: { managementTab: "members" } },
      { path: "members/:handle", component: () => import("./pages/MembersPage.vue"), meta: { managementTab: "members" } },
      { path: "comments", component: () => import("./pages/ReviewCommentsPage.vue"), meta: { managementTab: "comments" } },
      { path: "settings", component: () => import("./pages/ReviewSettingsPage.vue"), meta: { managementTab: "settings" } },
      // 活動的新增與編輯：新活動是 campaigns/new，第一次存好換成 campaigns/<id>
      { path: "settings/campaigns/:id", component: () => import("./pages/ReviewCampaignEditPage.vue"), meta: { managementTab: "settings" } },
      // 分享活動：佇列與內容詳情。同樣要在 :id 之前
      { path: "campaign", component: () => import("./pages/ReviewCampaignPage.vue"), meta: { managementTab: "campaign" } },
      // 數據看板要在 :id 之前，不然 stats 會被當成內容編號
      { path: "campaign/stats", component: () => import("./pages/ReviewCampaignStatsPage.vue"), meta: { managementTab: "campaign" } },
      { path: "campaign/:id", component: () => import("./pages/ReviewCampaignDetailPage.vue"), meta: { managementTab: "campaign" } },
      // 卡片賽事（只對測試分組開，門在 FeatureGate）：列表與編輯，新的一屆是 events/new。要在 :id 之前
      { path: "events", component: FeatureGate, meta: { feature: "events", page: () => import("./pages/ReviewEventsPage.vue"), managementTab: "events" } },
      { path: "events/:id", component: FeatureGate, meta: { feature: "events", page: () => import("./pages/ReviewEventEditPage.vue"), managementTab: "events" } },
      { path: "events/:id/awards", component: FeatureGate, meta: { feature: "events", page: () => import("./pages/ReviewEventAwardsPage.vue"), managementTab: "events", petAway: true } },
      // 發放：只有應用管理員看得到分頁（canEdit），其他人直接打網址看到一句說明；服務端每次都再判
      { path: "payouts", component: () => import("./pages/ReviewPayoutsPage.vue"), meta: { managementTab: "payouts" } },
      // 部落格：文章列表＋欄目、編輯器。要在 :id（卡片審核詳情）之前，不然 blog 會被當成審核編號
      { path: "blog", component: () => import("./pages/ReviewBlogPage.vue"), meta: { managementTab: "blog" } },
      // 新文章是 blog/new：跟既有文章同一條記錄，第一次存好換成 blog/<id> 時編輯器的離開提醒還掛著
      { path: "blog/:id", component: () => import("./pages/ReviewBlogEditorPage.vue"), meta: { managementTab: "blog" } },
      { path: "manage", redirect: (to) => ({ path: withLocale("/review/cases", localeOf(to)), query: to.query, hash: to.hash }) },
      ...(stageSite ? [{ path: ":id", component: stageSite.loadReview, meta: { managementTab: "reviews", petQuietOnPhone: true, petAway: true } }] : []),
    ],
  },
  { path: "auth/callback", component: () => import("./pages/CallbackPage.vue"), meta: { adultLogin: "callback" } },
  // 換線路時帶著登入：原站與目的站各一個過場頁（伺服器那一跳 /auth/route/prepare 沒有畫面）
  { path: "auth/route/issue", component: () => goingToDevice() ? import("./pages/DeviceHandoffPage.vue") : import("./pages/RouteHandoffPage.vue"), meta: { bare: true, handoff: "issue" } },
  { path: "auth/route/complete", component: () => import("./pages/RouteHandoffPage.vue"), meta: { bare: true, handoff: "complete" } },
  // 404 也在語言前綴底下：/en/nope 要看到英文的 404，而不是被換回預設語言
  { path: ":pathMatch(.*)*", component: () => import("./pages/NotFoundPage.vue") },
];

/** device. 沒有首頁：登入後沒有要回的卡，或從找不到的頁離開，都到主站首頁。 */
function toMainHome(to: RouteLocationNormalized): false {
  const main = mainSiteLinks({ locale: localeOf(to), lp: (path) => path });
  location.replace(main.origin + main.lp("/"));
  return false;
}

/**
 * 卡片 App 網域與 device.（lib/site.ts 的 isPlayOnlyHost）只有三種頁：/<roleId>/ 是那張卡的對話頁，加上登入與回調。
 * 沒有語言前綴——每張卡 App 的範圍是 /<roleId>/，前綴會把頁面推出範圍；語言放 ?lang=。
 * 全部 bare：這裡沒有站台的頁首頁尾可去。
 */
const playAppPages = [
  { path: "/login", component: () => import("./pages/LoginPage.vue"), meta: { bare: true, adultLogin: "login" } },
  { path: "/auth/callback", component: () => import("./pages/CallbackPage.vue"), meta: { bare: true, adultLogin: "callback" } },
  // 主站帶著登入過來的最後一站（lib/device-page）
  ...(isDeviceHost() ? [
    { path: "/auth/route/complete", component: () => import("./pages/DeviceHandoffPage.vue"), meta: { bare: true, handoff: "complete" } },
    { path: "/", component: () => import("./pages/NotFoundPage.vue"), meta: { bare: true }, beforeEnter: toMainHome },
  ] : []),
  ...(stageSite ? [{ path: "/:roleId([^/]+)", component: stageSite.loadPlay, meta: { bare: true, playApp: true, preloadStage: true } }] : []),
  { path: "/:pathMatch(.*)*", component: () => import("./pages/NotFoundPage.vue"), meta: { bare: true } },
];

// Vue Router 會在 createWebHistory 當下記住網址；先記下 TWA 身分並清掉導航 metadata。
rememberAndroidAppLaunch();
export const router = createRouter({
  history: createWebHistory(),
  routes: isPlayOnlyHost()
    ? playAppPages
    : [
        {
          // 前綴用列舉而不是萬用參數：不然 /cards/xxx 的 cards 會被當成語言代碼。
          path: `/:locale(${PREFIXED.join("|")})?`,
          children: pages,
        },
      ],
  scrollBehavior: scrollFor,
});

/** 換頁面回頂端、返回鍵回原位；頁面標了 keepScrollOnQuery 時，同一頁只改網址參數（切分區、排序）不動捲動位置。 */
export function scrollFor(to: RouteLocationNormalized, from: RouteLocationNormalized, saved: { left: number; top: number } | null) {
  if (saved && to.meta.board) return nextTick().then(() => new Promise<{ left: number; top: number }>(resolve => requestAnimationFrame(() => resolve(boardScrollPosition(saved)))));
  // 其他列表回來時重新讀：等它長回原來的高度再捲（lib/scroll-restore.ts）
  if (saved) return whenScrollable(saved);
  if (to.path === from.path && to.meta.keepScrollOnQuery) return false;
  // 同一頁的目錄連結：瀏覽器或頁面自己捲到那一節，這裡再回頂端就把它拉走了
  if (to.path === from.path && to.hash) return false;
  // 首頁只換類型（窄螢幕的類型浮層、寬螢幕的類型列）不動：浮層開著連點好幾個，每點一下都捲回頂端就得再滑下來（owner 2026-11-03）。
  // 換排序、換榜照舊回頂端；換類型時一併清掉的 offset／cursor 不算別的改動
  if (to.meta.board && to.path === from.path && onlyTagsChanged(to.query, from.query)) return false;
  // 桌機在設定裡換區只換右邊的面板，左邊列表與捲動位置不動；手機是換一整頁，照常回頂端。帶 # 的由設定頁自己捲到那一張卡
  if (to.meta.settings && from.meta.settings && settingsTwoColumns()) return false;
  return { top: 0 };
}

function onlyTagsChanged(to: LocationQuery, from: LocationQuery): boolean {
  const same = (k: string) => JSON.stringify(to[k] ?? null) === JSON.stringify(from[k] ?? null);
  const keys = new Set([...Object.keys(to), ...Object.keys(from)].filter(k => k !== "offset" && k !== "cursor"));
  return !same("tag") && [...keys].every(k => k === "tag" || same(k));
}

const isLocaleCode = (v: unknown): v is string => typeof v === "string" && LOCALE_CODES.includes(v);

/** 目前路徑的語言。主站看前綴，沒有就是預設語言；卡片 App 網域看 ?lang=，沒有就照瀏覽器偏好。 */
export const localeOf = (route: { params: Record<string, unknown>; query?: Record<string, unknown>; matched?: RouteLocationNormalized["matched"] }) => {
  // 首屏先掛頁首，useRoute() 此時還沒有網址參數。沿用 main.ts 已套用的語言。
  if (route.matched === START_LOCATION.matched) return String(i18n.global.locale.value);
  if (isPlayOnlyHost()) return isLocaleCode(route.query?.lang) ? route.query.lang : detectLocale();
  return (route.params.locale as string) || SOURCE_LOCALE;
};

/** 組出帶目前語言的路徑。所有站內連結都要經過它，否則點一下就掉回預設語言。主站是前綴，卡片 App 網域是 ?lang=。 */
export function withLocale(path: string, locale: string): string {
  const clean = path.startsWith("/") ? path : `/${path}`;
  if (isPlayOnlyHost()) return `${clean}${clean.includes("?") ? "&" : "?"}lang=${encodeURIComponent(locale)}`;
  return locale === SOURCE_LOCALE ? clean : `/${locale}${clean === "/" ? "" : clean}`;
}

// 分享連結的 ?ref=：沒登入的訪客記下來（註冊後自動帶入，lib/share-ref.ts），然後從網址拿掉——
// 不然他再轉發這張卡，帶出去的還是原分享者的碼。登入中的人本來就不是新註冊，不記。
// 活動分享短碼 ?s=：合法的才是我們的，不論登入與否都送一次訪客計數，碼只替沒登入的人記下（同 ref），同樣從網址拿掉；
// 之後的登入連結（例如活動頁的 returnTo）不再帶 s，靠瀏覽器的紀錄綁定。
router.beforeEach((to) => {
  captureGa4Source(new URL(to.fullPath, location.origin).href);
  notePromoPost(new URL(to.fullPath, location.origin).href);
  const share = campaignShareFromQuery(to.query.s);
  if (!("ref" in to.query) && !share) return true;
  const code = refFromQuery(to.query.ref);
  if (code && signedInHint() === null) rememberShareRef(code);
  if (code) noteShareOpen(code, /\/cards\/([^/?#]+)/.exec(to.path)?.[1] ?? null);
  if (code) noteArrivalWithShareRef();
  if (share) noteCampaignShare(share);
  const { ref: _ref, ...query } = to.query;
  if (share) delete query.s;
  return { path: to.path, query, hash: to.hash, replace: true };
});

/** 設定頁現在是不是兩欄（跟 SettingsPage 的容器查詢同一個切換點）：換區時頁面還是同一個，量得到 */
function settingsTwoColumns(): boolean {
  return (document.querySelector<HTMLElement>(".settings")?.clientWidth ?? 0) > 760;
}

/**
 * 設定的網址整理：不認得的區回列表；改版前的 /settings#hidden 這類深連結換到那張卡現在所在的區。
 * 沒有遊玩人設的那一家沒有「遊玩」區（列表上也不畫那一列）。
 */
export function settingsRedirect(to: Pick<RouteLocationNormalized, "path" | "hash" | "query" | "params" | "meta">) {
  if (!to.meta.settings) return null;
  const locale = localeOf(to);
  const section = to.params.section;
  if (section && (!isSettingsSection(section) || (section === "play" && !can("persona")))) {
    return { path: withLocale("/settings", locale), query: to.query, replace: true };
  }
  const moved = !section ? LEGACY_SETTINGS_HASH[to.hash] : undefined;
  if (moved) return { path: withLocale(`/settings/${moved}`, locale), query: to.query, hash: to.hash, replace: true };
  return null;
}

let firstNavigation = true;

export function resetFirstNavigationForTest(): void {
  firstNavigation = true;
}

router.beforeEach(async (to) => {
  const locale = localeOf(to);

  // 卡片 App 網域：/<roleId> 補上結尾斜線——App 的範圍是 /<roleId>/，少了斜線就在範圍外
  if (isPlayOnlyHost() && to.meta.playApp && !to.path.endsWith("/")) {
    return { path: `${to.path}/`, query: to.query, hash: to.hash, replace: true };
  }

  // 第一次進站且網址沒帶語言前綴時，先看使用者主動記住的語言，沒有再照瀏覽器偏好轉一次。
  // 帶前綴的網址一律照前綴走；之後站內導航不再自動轉。
  if (firstNavigation) {
    firstNavigation = false;
    if (!isPlayOnlyHost() && !to.params.locale) {
      const detected = detectLocale();
      if (detected !== SOURCE_LOCALE) {
        // hash 要跟著走：換線路的過場頁把一次性的單號放在 # 後面，丟了就換不過去
        return { path: withLocale(to.path, detected), query: to.query, hash: to.hash, replace: true };
      }
    }
  }

  // Static assets are public. Start before locale/session waits; the auth gate and
  // player installation still run in their original order.
  if (to.meta.preloadStage) void stageSite?.preload();
  // Keep cold-start downloads parallel with session restore. In-app navigation
  // waits for the URL change so a stale chunk reload targets the editor.
  if (to.meta.workspace && router.currentRoute.value === START_LOCATION) void stageSite?.loadEditor().catch(() => {});
  // 這一頁的程式碼跟語言包同時下載。原本要等語言包與整串守衛跑完，vue-router 才開始抓頁面，
  // 冷開首頁時頁面程式碼晚了約 0.6 s 才出發（2026-09-26 實測）。同一個 import 之後再呼叫會拿到同一份。
  for (const record of to.matched) {
    const view = record.components?.default;
    if (typeof view === "function") void (view as () => Promise<unknown>)().catch(() => {});
  }
  // 換語言之前就把這一頁的文案包備好，畫面不會先冒出一排鍵名；載不到就讓這次導航失敗，跟頁面程式碼載不到一樣
  if (to.meta.componentsMessages) await loadComponentsMessages(locale);
  // 先備好文案，頁面仍可能載入失敗或被取消。確認成功才切換目前介面的語言。
  await loadLocale(locale);

  // 這一家沒有的功能就沒有那一頁。擋在登入之前——不該為了一個進不去的頁先要人登入。
  // 入口本身也會依能力隱藏；這裡守的是直接貼網址與舊書籤。帶 meta.page 的由 FeatureGate 決定，不在這裡轉走。
  if (to.meta.feature && !to.meta.page && !can(to.meta.feature as Parameters<typeof can>[0])) {
    return { path: isPlayOnlyHost() ? "/" : withLocale("/", locale), replace: true };
  }

  if (to.meta.board || to.meta.search) {
    const tags = selectedTags(to.query.tag);
    if (tags.some(isAdultTag)) {
      const session = useSession();
      await session.restore();
      if (session.me) await session.ensureProfile();
      if (!adultTagsVisible(session)) {
        const kept = tags.filter(tag => !isAdultTag(tag));
        const { tag: _tag, offset: _offset, cursor: _cursor, ...query } = to.query;
        return { path: to.path, query: { ...query, ...(kept.length ? { tag: kept } : {}) }, hash: to.hash, replace: true };
      }
    }
  }

  // 聖誕通行證與 2026 年報：開關關著，或預覽模式下看起來沒登入（身分、這個瀏覽器的記錄、首頁說帶著登入 cookie 都沒有），直接回首頁，
  // 不先要人登入（登入了但沒有預覽資格的，頁面拿到 404 再回首頁）
  if (to.meta.xmas2026) {
    const mode = await xmasSwitch();
    if (mode === "off" || (mode === "preview" && !useSession().me && !signedInGuess())) return { path: withLocale("/", locale), replace: true };
  }

  if (!to.meta.auth) return true;
  const session = useSession();
  // 先到本站的登入頁，不直接跳去供應商：登入方式是這個站的事，供應商只是其中一種。
  // query 要分開給：物件位置的 path 不帶查詢字串（vue-router 只讀 path 本身），塞在 path 裡會被丟掉
  const query: Record<string, string> = to.fullPath === "/" ? {} : { returnTo: to.fullPath };
  // 卡片 App 網域的語言在查詢字串裡，不在路徑上：得放進 query 物件，放在 path 裡會被丟掉
  const login = isPlayOnlyHost() ? { path: "/login", query: { ...query, lang: locale }, replace: true } : { path: withLocale("/login", locale), query, replace: true };
  // 上次在這個瀏覽器是登入的：先開頁，身分在背景確認，不讓整頁等那一趟（約 0.6 s）；
  // 確認下來不是登入狀態就換到登入頁。只給會自己處理「身分還沒到」的頁面用。
  if (to.meta.optimisticAuth && !session.ready && signedInHint() !== null) {
    void session.restore().then(() => {
      if (!session.me && !session.restoreError && router.currentRoute.value.fullPath === to.fullPath) void router.replace(login);
    });
    return true;
  }
  await session.restore();
  if (session.me || session.restoreError) return true;
  return login;
});

/**
 * 換頁後把焦點放到主內容上。鍵盤與讀屏使用者點了連結，焦點不該留在上一頁那顆
 * 已經不存在的按鈕上；main 有 tabindex=-1，能接焦點但不進 Tab 順序。
 */
/** 路由 → 來源標記。API 請求帶著它，服務端才知道這次瀏覽是從哪一頁走過來的。 */
export function surfaceOf(path: string): string {
  if (isPlayOnlyHost()) return path.startsWith("/login") || path.startsWith("/auth") ? "login" : "play";
  const bare = "/" + path.replace(/^\/(zh-Hans|en|ja|ko)(?=\/|$)/, "").replace(/^\//, "");
  if (bare === "/" || bare.startsWith("/discover")) return "board";
  if (bare.startsWith("/search")) return "search";
  if (bare.startsWith("/cards")) return "card";
  if (bare.startsWith("/games")) return "game";
  if (bare.startsWith("/components")) return "components";
  if (bare.startsWith("/authors")) return "author";
  if (bare.startsWith("/achievements")) return "board";
  if (bare.startsWith("/mine")) return "mine";
  if (bare.startsWith("/me/presets")) return "presets";
  if (bare.startsWith("/me/instructions")) return "instructions";
  if (bare.startsWith("/preset-library") || bare.startsWith("/presets")) return "presets";
  // 活動頁、活動中心（含「我參加的」）與卡片賽事都算活動
  if (bare.startsWith("/campaign") || /^\/events\/?$/.test(bare)) return "campaign";
  if (bare.startsWith("/create")) return "create";
  if (bare.startsWith("/wallet")) return "wallet";
  // 簽到頁與機率公告
  if (bare.startsWith("/checkin")) return "checkin";
  // 月卡轉址頁（畫布積分不夠那張卡的月卡連結先到這裡）
  if (bare.startsWith("/go/topup")) return "wallet";
  if (bare.startsWith("/go/plan")) return "plan";
  if (bare.startsWith("/play")) return "play";
  if (bare.startsWith("/review")) return "review";
  if (bare.startsWith("/updates")) return "updates";
  if (bare.startsWith("/blog")) return "blog";
  if (bare === "/about" || bare === "/about/") return "about";
  return "404";
}

router.beforeEach((to) => settingsRedirect(to) ?? true);

// 先於任何 API 請求設好：beforeEach 的下游就是頁面元件的 setup，那裡才開始 fetch
router.beforeEach((to) => { setSurface(surfaceOf(to.path)); });

router.afterEach((to, from, failure) => {
  if (failure) return;
  const locale = localeOf(to);
  activateLocale(locale);
  // 頁面可在掛載後覆寫這個預設標題。
  document.title = to.meta.componentsMessages ? pageTitle(String(i18n.global.t("componentLibrary.title"))) : pageTitle();
  ga4PageView();
  const initial = from === START_LOCATION;
  if (!isPlayOnlyHost() && (initial || to.path !== from.path)) {
    const barePath = locale === SOURCE_LOCALE ? to.path : to.path.replace(`/${locale}`, "") || "/";
    updateHreflang(barePath, initial);
    updateMarkdownTwin(barePath, locale);
  }
  if (to.path === from.path) return;
  void nextTick(() => document.querySelector<HTMLElement>("main")?.focus({ preventScroll: true }));
});
