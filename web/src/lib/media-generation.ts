import { ApiError, describeApiError } from "./api";
import { apiBaseOf, type ProviderId } from "./provider";

/**
 * 以登入身分生成圖片（Arkolink /open/v1/generations），依錢包的生圖准入扣點，要 media.generate 授權；
 * 結果先留在供應商 7 天（快取區），作者挑了才存進資源庫，存檔另外要 role.write。錯誤是 OpenAI 信封 {error:{type,code,message}}，
 * 丟出的 ApiError.code 取 error.code，沒有就取 error.type，畫面按 status 與 code 說話。
 */
export class ImageCreditsError extends ApiError {
  constructor(message: string, readonly imageCreditsAvailable: number) {
    super(402, message, "insufficient_quota");
  }
}

/** 有沒有模型收參考圖。沒有時，各頁都不提供加參考圖的入口。 */
export const takesReferences = (models: GenerationModel[]) => models.some((m) => m.maxReferences > 0);

export interface GenerationModel {
  id: string;
  name: string;
  /** 同一模型分線路上架時的線路名（已照 language 在地化）；同名的幾個模型靠它分得出來。 */
  laneName?: string;
  /** 每張最低價；有幾檔價（依尺寸）時畫面寫「起」。 */
  credits: number;
  priced: number;
  sizes: string[];
  maxImages: number;
  /** 一次最多帶幾張參考圖（資源庫裡本人的圖）；0 是這個模型不收參考圖。 */
  maxReferences: number;
}
export interface GenerationTask {
  id: string;
  status: "queued" | "in_progress" | "completed" | "failed";
  urls: string[];
  code?: string;
  model?: string;
  /** 價目檔：圖片是尺寸（例如 1024x1536）。 */
  size?: string;
  credits?: number;
  /** 秒（Unix）。 */
  createdAt?: number;
  expiresAt?: number;
  /** 照 urls 對齊：第幾張已經存進資源庫（資源庫檔案 id），沒存的是空字串。 */
  saved: string[];
  /** 照 urls 對齊：存進資源庫的網址（只有「已保存」那頁有；結果過期後只剩它）。 */
  savedUrls?: string[];
}
/** 生成紀錄的分頁：unsaved 未處理、saved 已保存、all 全部。 */
export type GenerationView = "unsaved" | "saved" | "all";
/** 存好的一張：結果裡的第幾張、資源庫檔案與網址。 */
export interface SavedImage {
  index: number;
  assetId: string;
  url: string;
}
/** Agent 模式的一組：ref 是 none（不用參考圖）、given（作者附的參考圖）、anchor（跟計畫第一組畫出來的角色走）。 */
export interface PlanShot {
  title: string;
  skill: string;
  prompt: string;
  shape: "tall" | "wide" | "square";
  count: number;
  reference: "none" | "given" | "anchor";
}
export interface GenerationPlan {
  summary: string;
  shots: PlanShot[];
  /** 寫這份計畫的對話扣了多少點。 */
  credits: number;
}
/** 按下「產生計畫」前先說的點數：通常幾點、內容多時幾點。 */
export interface PlanEstimate { typical: number; max: number }
/** 存到哪裡：真的資料夾給 folderIds，只以路徑存在的夾給 directory，根目錄不給。 */
export type SaveTarget = { folderIds?: string[]; directory?: string; roleId?: never; field?: never } | { roleId: string; field: "background" | "backgroundLandscape" | "shareImage"; folderIds?: never; directory?: never };

const POLL_MS = 3000;

function task(raw: Record<string, any>): GenerationTask {
  // urls 跟結果的第幾張對齊：刪掉或過期的那張是空字串，存檔、刪除都用這個位置
  const data: { url?: string; asset_id?: string; saved_url?: string }[] = raw.data ?? [];
  const savedUrls = data.map((d) => d.saved_url ?? "");
  return {
    id: String(raw.id ?? ""),
    status: raw.status ?? "in_progress",
    urls: data.map((d) => d.url ?? ""),
    saved: data.map((d) => (d.asset_id ? String(d.asset_id) : "")),
    ...(savedUrls.some(Boolean) ? { savedUrls } : {}),
    ...(raw.error?.code ? { code: String(raw.error.code) } : {}),
    ...(raw.model ? { model: String(raw.model) } : {}),
    ...(raw.price_tier ? { size: String(raw.price_tier) } : {}),
    ...(raw.created_at ? { createdAt: Number(raw.created_at) } : {}),
    ...(raw.expires_at ? { expiresAt: Number(raw.expires_at) } : {}),
    ...(typeof raw.credits === "number" ? { credits: raw.credits } : {}),
  };
}

export function generationClient(provider: ProviderId, credentials: (rejectedToken?: string) => Promise<string | null>) {
  const base = `${apiBaseOf(provider)}/open/v1/generations`;
  async function call(path: string, init: RequestInit = {}, prefix = base) {
    const token = await credentials();
    if (!token) throw new ApiError(401, describeApiError(401, ""));
    const send = (bearer: string) => fetch(prefix + path, { ...init, headers: { ...init.headers, Authorization: `Bearer ${bearer}` } });
    let r = await send(token);
    if (r.status === 401) {
      const renewed = await credentials(token);
      if (renewed && renewed !== token) r = await send(renewed);
    }
    const body = await r.json().catch(() => ({}));
    if (!r.ok) {
      const code = String(body.error?.code || body.error?.type || "");
      const message = describeApiError(r.status, "");
      const amount: unknown = body.error?.imageCreditsAvailable;
      if (path === "/images" && r.status === 402 && code === "insufficient_quota"
        && typeof amount === "number" && Number.isSafeInteger(amount) && amount >= 0) {
        throw new ImageCreditsError(message, amount);
      }
      throw new ApiError(r.status, message, code, undefined, typeof body.error?.reason === "string" ? body.error.reason : "");
    }
    return { status: r.status, body };
  }
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    call(path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

  return {
    /** language：頁面目前的語言（zh-Hant／zh-Hans／en／ja／ko），線路名照它回。 */
    async models(language?: string): Promise<GenerationModel[]> {
      const { body } = await call("/models" + (language ? `?${new URLSearchParams({ language })}` : ""));
      return (body.data ?? [])
        .filter((m: any) => m.type === "image" && m.capabilities?.sizes?.length)
        .map((m: any) => {
          const prices = Object.values(m.pricing?.credits ?? {}).map(Number).filter(Number.isFinite);
          return {
            id: String(m.id),
            name: String(m.name || m.id),
            ...(m.lane_name ? { laneName: String(m.lane_name) } : {}),
            credits: prices.length ? Math.min(...prices) : 0,
            priced: prices.length,
            sizes: m.capabilities.sizes.map(String),
            maxImages: Math.max(1, Number(m.capabilities.max_images) || 1),
            maxReferences: Math.max(0, Number(m.capabilities.max_reference_images) || 0),
          };
        })
        .sort((a: GenerationModel, b: GenerationModel) => a.credits - b.credits);
    },
    /** 同一個 key 重送是同一個任務、只扣一次；換一次生成就換一個 key。images 是參考圖（本人資源庫的網址）。 */
    async create(input: { model: string; prompt: string; size: string; n: number; images?: string[] }, idempotencyKey: string): Promise<GenerationTask> {
      const { status, body } = await post("/images", input, { "Idempotency-Key": idempotencyKey });
      // 200 是等到了結果（任務在 task 底下）；202 回的就是任務本身，要接著查。
      if (status !== 200) return task(body);
      const result = task(body);
      return { ...task(body.task ?? {}), status: "completed", urls: result.urls, saved: result.saved };
    },
    async get(id: string): Promise<GenerationTask> {
      return task((await call(`/${encodeURIComponent(id)}`)).body);
    },
    /** 一直查到完成或失敗；aborted() 為真就停（頁面關了）。 */
    async wait(first: GenerationTask, aborted: () => boolean, delay = POLL_MS): Promise<GenerationTask> {
      let t = first;
      while (t.status !== "completed" && t.status !== "failed" && !aborted()) {
        await new Promise((r) => setTimeout(r, delay));
        if (aborted()) break;
        t = await this.get(t.id);
      }
      return t;
    },
    /**
     * Agent 模式：把一句想法排成幾組生圖（只寫計畫、不生圖），照一般對話計價。
     * 伺服器沒開 Agent 模式時是 404；排不出能用的計畫是 422 plan_unreadable（對話照扣），reason 是 refused 時是模型不寫這段內容。
     */
    async plan(input: { idea: string; language: string; hasReference: boolean; maxImages: number }): Promise<GenerationPlan> {
      const { body } = await post("/plan", { idea: input.idea, language: input.language, has_reference: input.hasReference, max_images: input.maxImages });
      return { summary: String(body.summary ?? ""), shots: body.shots ?? [], credits: Number(body.credits) || 0 };
    },
    /** Agent 模式寫一份計畫大約幾點，照伺服器目前用的規劃模型算；沒開 Agent 模式是 null。 */
    async planEstimate(): Promise<PlanEstimate | null> {
      const plan = (await call("/models")).body.plan;
      const typical = Number(plan?.typical_credits), max = Number(plan?.high_credits);
      return typical > 0 && max > 0 ? { typical, max } : null;
    },
    /** 本人的生成紀錄，新的在前；before 是上一頁回來的 next（沒有下一頁時 next 是 null）。 */
    async list(view: GenerationView = "all", before?: number, limit = 20): Promise<{ tasks: GenerationTask[]; next: number | null }> {
      const q = new URLSearchParams({ type: "image", view, limit: String(limit), ...(before ? { before: String(before) } : {}) });
      const { body } = await call(`?${q}`);
      return { tasks: (body.data ?? []).map(task), next: typeof body.next_before === "number" ? body.next_before : null };
    },
    /** 刪掉還沒存的結果；index（從 0 起）只刪那一張，不給就是這一批所有沒存的。回刪了幾張。 */
    async remove(id: string, index?: number): Promise<number> {
      const q = index === undefined ? "" : `?index=${index}`;
      const { body } = await call(`/${encodeURIComponent(id)}${q}`, { method: "DELETE" });
      return Number(body.deleted) || 0;
    },
    /**
     * 只存挑中的幾張、各自取名（空的照預設取名）。同一張重送回同一個檔案；
     * 名字跟資源庫裡已有的撞了丟 409 name_taken，原本的檔案不會被換掉。
     */
    async save(id: string, target: SaveTarget, items: { index: number; name?: string }[]): Promise<SavedImage[]> {
      const { body } = await post(`/${encodeURIComponent(id)}/save`, { ...target, items });
      return (body.assets ?? []).map((a: any) => ({ index: Number(a.index), assetId: String(a.asset_id), url: String(a.url ?? "") }));
    },
  };
}
export type GenerationClient = ReturnType<typeof generationClient>;
