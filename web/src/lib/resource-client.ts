import { ApiError, describeApiError, MP3_CONTENT_MISMATCH, UNITY_DATA_DISABLED, UNITY_DATA_INVALID } from "./api";
import { apiBaseOf, type ProviderId } from "./provider";
import { canonicalType } from "./media-type";
import { DEFAULT_PROVIDER } from '@/lib/provider';
import type { LibraryDeleteOptions, LibraryDeleteReport } from "./library-delete";

// 直傳多久完全沒有進度就放棄。
const UPLOAD_STALL_MS = 60_000;
export type ResourceId = string | number;
export interface Resource {
  id: ResourceId;
  imageUrl: string;
  fileName?: string;
  kind: string;
  mimeType?: string;
  byteSize: number | null;
  pixelWidth?: number;
  pixelHeight?: number;
  createTime?: string;
  moderationState?: string;
  thumbnailUrl?: string;
}
export interface Folder {
  folderId: string;
  name: string;
  imageCount: number;
}
export interface Capabilities {
  kinds: string[];
  formats: string[];
  engineAssetWrites?: Partial<Record<import("../../../src/engine-asset").Engine, boolean>>;
  maxFileBytes: number | null;
  search: boolean;
  sorts: string[];
  overwrite: boolean | null;
  relativePaths?: boolean;
  /** 改名／搬動會連路徑與網址一起改（一個檔案只在一個資料夾），舊網址隨即失效 */
  moves?: boolean;
}
export interface ResourceQuery {
  scope: string;
  folderId?: string;
  kind: string;
  page: number;
  pageSize: number;
  q?: string;
  sort?: string;
}
export interface ResourcePage {
  items: Resource[];
  total: number;
  usedBytes: number | null;
  byteQuota: number | null;
  libraryPrefix: string;
  capabilities: Capabilities;
}
const numeric = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
/** Fixed issuer/account; renewable credentials keep the same resumable upload state. */
export function resourceClient(provider: ProviderId, credentials: string | ((rejectedToken?: string) => Promise<string | null>)) {
  const base = apiBaseOf(provider);
  async function authorizedFetch(path: string, init: RequestInit) {
    const token = typeof credentials === "string" ? credentials : await credentials();
    if (!token) throw new ApiError(401, describeApiError(401, ""));
    const send = (bearer: string) => fetch(`${base}/open/v1/image/${path}`, {
      ...init,
      headers: { ...init.headers, Authorization: `Bearer ${bearer}` },
    });
    const response = await send(token);
    if (response.status !== 401 || typeof credentials === "string") return response;
    // Only rejected credentials trigger one renewal. Do not replay storage PUTs
    // or discard upload intents/completion receipts while renewing authorization.
    const renewed = await credentials(token);
    return renewed && renewed !== token ? send(renewed) : response;
  }
  async function request(path: string, body?: unknown) {
    const r = await authorizedFetch(path, {
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined
        ? {}
        : { method: "POST", body: JSON.stringify(body) }),
    });
    const b = await r.json().catch(() => ({}));
    if (!r.ok || (typeof b.code === "number" && b.code !== 0))
      throw new ApiError(
        r.status,
        describeApiError(r.status, b.error || b.message || "", b.detail),
        b.error || "",
        undefined,
        b.detail?.reason,
      );
    return b.data ?? {};
  }
  type UploadState = {
    intent?: { uploadId: string; uploadUrl: string; contentType?: string };
    stored?: boolean;
    contentError?: ApiError;
    done?: { imageId: ResourceId; imageUrl: string };
    attached: Set<string>;
  };
  const uploadStates = new WeakMap<File, UploadState>();
  // 目錄上傳保留瀏覽器給的相對路徑；在一個尚未真的存在的夾（只有子夾的路徑）裡上傳時，由頁面補上那段前綴。
  const relativePath = (file: File, prefix: string) => {
    const rel = file.webkitRelativePath || (prefix ? file.name : "");
    return prefix && rel ? `${prefix}/${rel}` : rel;
  };
  async function legacy(file: File, folderIds: string[], prefix = "") {
    const form = new FormData();
    form.append("file", file);
    const rel = relativePath(file, prefix);
    if (provider === DEFAULT_PROVIDER && rel) form.append("relativePath", rel);
    for (const id of folderIds) form.append("folderIds", id);
    const r = await authorizedFetch("upload", {
      method: "POST",
      body: form,
    });
    const b = await r.json().catch(() => ({}));
    if (!r.ok)
      throw new ApiError(
        r.status,
        describeApiError(r.status, b.error || "", b.detail),
        b.error || "",
      );
    const data = b.data ?? {};
    if (!data.imageUrl && !data.url)
      throw new ApiError(502, describeApiError(502, ""));
    return { imageId: data.imageId, imageUrl: data.imageUrl || data.url };
  }
  return {
    async list(query: ResourceQuery): Promise<ResourcePage> {
      const q = new URLSearchParams({
        scope: query.scope,
        kind: query.kind,
        pageNum: String(query.page),
        pageSize: String(query.pageSize),
      });
      if (query.folderId) q.set("folderId", query.folderId);
      if (query.q) q.set("q", query.q);
      if (query.sort) q.set("sort", query.sort);
      const d = await request(`list?${q}`);
      const c = d.capabilities;
      return {
        items: (d.imageList ?? []).map((v: Resource) => ({
          ...v,
          kind: v.kind || "image",
          byteSize: numeric(v.byteSize),
        })),
        total: d.total ?? 0,
        usedBytes: numeric(d.usedBytes),
        byteQuota: numeric(d.byteQuota),
        libraryPrefix: d.libraryPrefix ?? "",
        capabilities: {
          kinds:
            c?.kinds ??
            (provider === DEFAULT_PROVIDER
              ? ["image", "video", "audio", "font", "code", "data"]
              : ["image", "video", "audio", "font"]),
          formats: c?.formats ?? [],
          engineAssetWrites: c?.engineAssetWrites,
          maxFileBytes: numeric(c?.maxFileBytes),
          search: c?.search === true,
          sorts: c?.sorts ?? [],
          overwrite: typeof c?.overwrite === "boolean" ? c.overwrite : null,
          relativePaths: c?.relativePaths === true,
          moves: c?.moves === true,
        },
      };
    },
    async folders(): Promise<Folder[]> {
      return ((await request("folder/list")).folders ?? []).map((f: Record<string, unknown>) => ({
        folderId: String(f.folderId ?? f.id), name: String(f.name), imageCount: Number(f.imageCount ?? f.itemCount ?? 0),
      }));
    },
    async folder(
      action: "create" | "rename" | "delete" | "addItems" | "removeItems",
      body: unknown,
    ) {
      return request(`folder/${action}`, body);
    },
    async remove(ids: string[], options: LibraryDeleteOptions): Promise<LibraryDeleteReport> {
      return request("delete", { imageIds: ids, ...options });
    },
    async upload(
      file: File,
      folderIds: string[],
      progress: (n: number) => void,
      prefix = "",
    ) {
      const contentType = canonicalType(file);
      const state = uploadStates.get(file) ?? { attached: new Set<string>() };
      uploadStates.set(file, state);
      if (state.contentError) throw state.contentError;
      if (!state.done) {
        if (!state.intent) {
          try {
            state.intent = await request("uploadIntent", {
              byteSize: file.size,
              contentType,
            });
          } catch (e) {
            if (e instanceof ApiError && e.status === 404)
              state.done = await legacy(file, folderIds, prefix);
            else throw e;
          }
        }
        if (!state.done && state.intent) {
          const intent = state.intent;
          if (!state.stored) {
            try {
              await new Promise<void>((resolve, reject) => {
                const xhr = new XMLHttpRequest();
                xhr.open("PUT", intent.uploadUrl);
                xhr.setRequestHeader(
                  "Content-Type",
                  intent.contentType || contentType,
                );
                // 不設總時限：100 MiB 在慢網路上可能要好幾分鐘，只要位元組還在走就等。
                // 一分鐘完全沒有進度才算卡住，放棄這次上傳。
                let stall: ReturnType<typeof setTimeout> | undefined;
                const watch = () => {
                  clearTimeout(stall);
                  stall = setTimeout(() => {
                    xhr.abort();
                    reject(new ApiError(408, describeApiError(503, "")));
                  }, UPLOAD_STALL_MS);
                };
                xhr.upload.onprogress = (e) => {
                  watch();
                  if (e.lengthComputable) progress(e.loaded / e.total);
                };
                xhr.onload = () => {
                  clearTimeout(stall);
                  if (xhr.status >= 200 && xhr.status < 300) resolve();
                  else
                    reject(
                      new ApiError(xhr.status, describeApiError(xhr.status, "")),
                    );
                };
                xhr.onerror = () => {
                  clearTimeout(stall);
                  reject(new ApiError(0, describeApiError(503, "")));
                };
                watch();
                xhr.send(file);
              });
              state.stored = true;
            } catch (e) {
              if (e instanceof ApiError && e.status === 0)
                state.done = await legacy(file, folderIds, prefix);
              else {
                if (e instanceof ApiError && e.status === 403)
                  state.intent = undefined;
                throw e;
              }
            }
          }
          if (!state.done)
            state.done = await request("uploadComplete", {
              uploadId: intent.uploadId,
              fileName: file.name,
              ...(provider === DEFAULT_PROVIDER && relativePath(file, prefix) ? { relativePath: relativePath(file, prefix) } : {}),
              folderIds,
            }).catch((error: unknown) => {
              // Harbor deleted the rejected payload. Keep the guidance for this File on retry.
              if (error instanceof ApiError && error.code === "invalid_param" &&
                  (error.reason === MP3_CONTENT_MISMATCH || error.reason === UNITY_DATA_INVALID || error.reason === UNITY_DATA_DISABLED))
                state.contentError = error;
              throw error;
            });
        }
      }
      const d = state.done;
      if (!d?.imageUrl) throw new ApiError(502, describeApiError(502, ""));
      // Retrying a folder assignment or completion must not create another upload.
      if (provider === DEFAULT_PROVIDER)
        for (const folderId of folderIds) {
          if (state.attached.has(folderId)) continue;
          await request("folder/addItems", { folderId, imageIds: [d.imageId] });
          state.attached.add(folderId);
        }
      progress(1);
      return d.imageUrl as string;
    },
  };
}
