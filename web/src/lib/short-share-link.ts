import { onScopeDispose, ref, watch } from "vue";
import { COMMUNITY_API } from "./config";
import { currentProvider } from "./provider";

type ShareTarget = { kind: "invite" } | { kind: "card"; cardId: string; s?: string };

export async function shortShareLink(
  target: ShareTarget,
  accessToken: () => Promise<string | null>,
): Promise<string> {
  const token = await accessToken();
  if (!token && target.kind === "invite") throw new Error("short_link_unavailable");
  const response = await fetch(`${COMMUNITY_API}/short-links`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Provider": currentProvider(),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(target),
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error("short_link_unavailable");
  const { url } = await response.json() as { url: string };
  const short = new URL(url);
  if (!/^\/[A-Za-z0-9]{8}$/.test(short.pathname) || short.search || short.hash || short.username || short.password
    || (short.protocol !== "https:" && !(short.protocol === "http:" && short.hostname === "localhost"))) {
    throw new Error("invalid_short_link");
  }
  return short.href;
}

/** Resolve before interacting with the clipboard so writing still uses the click's activation. */
export function useShortShareLink(key: () => string | null, load: () => Promise<string>) {
  const url = ref("");
  const failed = ref(false);
  const preparing = ref(false);
  let generation = 0;

  async function prepare() {
    if (!key() || preparing.value || url.value) return;
    const current = ++generation;
    preparing.value = true;
    failed.value = false;
    try {
      const result = await load();
      if (current === generation) url.value = result;
    } catch {
      if (current === generation) failed.value = true;
    } finally {
      if (current === generation) preparing.value = false;
    }
  }

  watch(key, () => {
    generation++;
    url.value = "";
    failed.value = false;
    preparing.value = false;
    void prepare();
  }, { immediate: true, flush: "sync" });
  onScopeDispose(() => { generation++; });
  return { url, failed, preparing, prepare };
}
