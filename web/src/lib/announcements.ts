import { computed, ref } from "vue";
import { communityRequest } from "./community";
import { useSession } from "./session";
import { unreadWindow, type Announcement, type AnnouncementHead, type Category } from "../../../shared/announcements";

const key = "hearthroom.announcementReads";
function localReads(): Map<string, number> {
  try {
    const entries = JSON.parse(localStorage.getItem(key) || "[]");
    return new Map(
      entries.filter(([id, time]: [string, number]) => typeof id === "string" && time > Date.now() - unreadWindow),
    );
  } catch {
    return new Map();
  }
}

// Each bell owns its snapshot. Discard late reads on account, provider or locale change.
export function useAnnouncements() {
  const session = useSession();
  const heads = ref<AnnouncementHead[]>([]);
  const items = ref<Announcement[]>([]);
  const unread = computed(() => heads.value.filter((item) => item.unread));
  const failed = ref(false);
  let generation = 0;
  let reads = localReads();
  function reset() {
    generation++;
    heads.value = [];
    items.value = [];
    reads = localReads();
    failed.value = false;
  }
  async function credentials() {
    if (!session.me) return null;
    const token = await session.accessToken();
    if (!token) throw new Error("Session unavailable");
    return token;
  }
  async function load(lang: string, summary = false) {
    const request = ++generation;
    try {
      const token = await credentials();
      if (generation !== request) return false;
      const path = "/announcements?lang=" + encodeURIComponent(lang) + (summary ? "&summary=1" : "");
      const data = await communityRequest<{ items: Announcement[] }>(
        path,
        token,
        "GET",
        undefined,
        AbortSignal.timeout(15000),
      );
      if (generation !== request) return false;
      if (!token) {
        for (const [id, time] of localReads()) reads.set(id, time);
        for (const item of data.items) if (reads.has(item.id)) item.unread = false;
      }
      heads.value = data.items;
      if (!summary) items.value = data.items;
      failed.value = false;
      return true;
    } catch {
      if (!summary && generation === request) failed.value = true;
      return false;
    }
  }
  async function mark(selection: { id: string } | { category: Category }) {
    const epoch = generation;
    const matches = (i: AnnouncementHead) =>
      "id" in selection ? i.id === selection.id : i.category === selection.category;
    const changed = unread.value.filter(matches);
    if (!changed.length) return;
    try {
      const token = await credentials();
      if (epoch !== generation) return;
      if (token) await communityRequest("/me/announcements/read", token, "POST", selection, AbortSignal.timeout(15000));
      else {
        for (const [id, time] of localReads()) reads.set(id, time);
        for (const item of changed) reads.set(item.id, item.startsAt);
        localStorage.setItem(key, JSON.stringify([...reads]));
      }
      if (epoch === generation) for (const item of changed) item.unread = false;
    } catch {
      if (epoch === generation) failed.value = true;
    }
  }
  function expire(now: number) {
    heads.value = heads.value.filter((i) => !i.endsAt || i.endsAt > now);
    items.value = items.value.filter((i) => !i.endsAt || i.endsAt > now);
    for (const i of heads.value) if (i.startsAt <= now - unreadWindow) i.unread = false;
  }
  return { items, heads, unread, failed, load, mark, reset, expire };
}
