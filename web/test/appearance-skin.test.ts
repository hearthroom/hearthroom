/**
 * 聖誕主題（data-skin）擁有才能套，擁有動態版才有落雪與彩燈；退款後下次載入退回原主題；
 * 要求減少動態的人預設不開動效。首頁活動橫幅、聖誕蘇綺與簽到禮盒不看擁有，只看 XMAS2026 開關與收起時間。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";

const root = document.documentElement;
function media(reduced = false) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("reduced-motion") ? reduced : false, media: query,
    addEventListener: () => {}, removeEventListener: () => {},
  }));
}
beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  delete root.dataset.skin; delete root.dataset.theme; delete root.dataset.mode;
  root.classList.remove("fx-on");
  media();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const load = () => import("../src/lib/appearance");

describe("聖誕主題", () => {
  it("擁有靜態版才能套；沒擁有的選了不套", async () => {
    const a = await load();
    a.setOwned(["theme_xmas_night"]);
    const ap = a.useAppearance();
    ap.setSkin("red");
    expect(root.dataset.skin).toBeUndefined();
    expect(localStorage.getItem("hearthroom.skin")).toBeNull();
    ap.setSkin("night");
    expect(root.dataset.skin).toBe("night");
    expect(root.dataset.mode).toBe("dark");
    expect(localStorage.getItem("hearthroom.skin")).toBe("night");
    // 只有靜態版：花環與主視覺，沒有動效
    expect(ap.fx.value).toBe(false);
    expect(root.classList.contains("fx-on")).toBe(false);
  });

  it("擁有 _a 才開動效；關掉後記在本機", async () => {
    const a = await load();
    a.setOwned(["theme_xmas_red", "theme_xmas_red_a"]);
    const ap = a.useAppearance();
    ap.setSkin("red");
    expect(ap.fx.value).toBe(true);
    expect(root.classList.contains("fx-on")).toBe(true);
    ap.setFx(false);
    expect(root.classList.contains("fx-on")).toBe(false);
    expect(localStorage.getItem("hearthroom.fx")).toBe("0");
  });

  it("選一般主題就離開聖誕主題，回到自己的深淺", async () => {
    localStorage.setItem("hearthroom.mode", "light");
    const a = await load();
    a.setOwned(["theme_xmas_warm"]);
    const ap = a.useAppearance();
    ap.setSkin("warm");
    expect(root.dataset.mode).toBe("dark");
    ap.setTheme("ocean");
    expect(root.dataset.skin).toBeUndefined();
    expect(root.dataset.theme).toBe("ocean");
    expect(root.dataset.mode).toBe("light");
  });

  it("鏡像被退款刪掉後，下次載入讀到擁有清單就退回原主題", async () => {
    localStorage.setItem("hearthroom.skin", "red");
    localStorage.setItem("hearthroom.theme", "ocean");
    const a = await load();
    a.useAppearance().init();
    // 擁有清單還沒讀到：先照本機套著（index.html 首繪前也是這樣）
    expect(root.dataset.skin).toBe("red");
    expect(root.dataset.theme).toBeUndefined();
    a.setXmasMode("off");
    expect(root.dataset.skin).toBe("red");
    a.setOwned(["avatar_xmas_chuchu"]);
    expect(root.dataset.skin).toBeUndefined();
    expect(root.dataset.theme).toBe("ocean");
    expect(localStorage.getItem("hearthroom.skin")).toBeNull();
  });

  it("系統要求減少動態：動效預設關，自己打開才開", async () => {
    media(true);
    const a = await load();
    a.setOwned(["theme_xmas_night", "theme_xmas_night_a"]);
    const ap = a.useAppearance();
    ap.setSkin("night");
    expect(ap.fx.value).toBe(false);
    ap.setFx(true);
    expect(ap.fx.value).toBe(true);
  });

  it("預覽鍵只給預覽模式下伺服器說看得到預覽的帳號", async () => {
    localStorage.setItem("hearthroom.skin.preview", "1");
    const a = await load();
    const ap = a.useAppearance();
    a.setXmasMode("on");
    a.setOwned([], true);
    ap.setSkin("warm");
    expect(root.dataset.skin).toBeUndefined();
    a.setXmasMode("preview");
    ap.setSkin("warm");
    expect(root.dataset.skin).toBe("warm");
    // 預覽資格沒了：沒擁有的主題退掉
    a.setOwned([], false);
    expect(root.dataset.skin).toBeUndefined();
  });

  it("重新載入：預覽主題在擁有清單、預覽資格與站台設定都到齊前不會被退掉", async () => {
    localStorage.setItem("hearthroom.skin.preview", "1");
    localStorage.setItem("hearthroom.skin", "warm");
    const a = await load();
    a.useAppearance().init();
    // 站台設定還沒到：先來的空擁有清單（還沒有預覽資格）不動本機主題
    a.setOwned([]);
    expect(root.dataset.skin).toBe("warm");
    expect(localStorage.getItem("hearthroom.skin")).toBe("warm");
    // 本人外觀帶著預覽資格到了，再來站台設定
    a.setOwned([], true);
    a.setXmasMode("preview");
    expect(root.dataset.skin).toBe("warm");
    expect(localStorage.getItem("hearthroom.skin")).toBe("warm");
  });

  it("站台設定先到、擁有清單還沒到：也不動本機主題", async () => {
    localStorage.setItem("hearthroom.skin.preview", "1");
    localStorage.setItem("hearthroom.skin", "night");
    const a = await load();
    a.useAppearance().init();
    a.setXmasMode("preview");
    expect(root.dataset.skin).toBe("night");
    a.setOwned([], true);
    expect(localStorage.getItem("hearthroom.skin")).toBe("night");
  });

  it("擁有永久有效：XMAS2026 關著也能套", async () => {
    const a = await load();
    a.setXmasMode("off");
    a.setOwned(["theme_xmas_red"]);
    a.useAppearance().setSkin("red");
    expect(root.dataset.skin).toBe("red");
  });
});

describe("所有人的節日元素", () => {
  const at = (iso: string) => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(iso)); };

  it("首頁橫幅與簽到禮盒不看擁有，照開關與時間窗", async () => {
    at("2026-12-24T12:00:00+08:00");
    const a = await load();
    const art = await import("../src/lib/checkin-art");
    a.setOwned([]);
    expect(a.festiveOn()).toBe(false);
    expect(art.boxThumb("day")).toBe("/mascot/checkin/box-day-64.webp");
    a.setXmasMode("on");
    expect(a.festiveOn()).toBe(true);
    expect(art.boxThumb("day7")).toBe(art.XMAS_GIFT);
    expect(art.festiveGift()).toBe(art.XMAS_GIFT);
    // 收起的那一刻
    vi.setSystemTime(new Date("2027-01-03T04:00:00+08:00"));
    expect(a.festiveOn()).toBe(false);
    expect(art.boxThumb("day")).toBe("/mascot/checkin/box-day-64.webp");
    expect(art.festiveGift()).toBeNull();
  });

  it("預覽模式：只有伺服器說看得到預覽的帳號看得到", async () => {
    at("2026-12-20T05:00:00+08:00");
    const a = await load();
    a.setXmasMode("preview");
    expect(a.festiveOn()).toBe(false);
    a.setOwned([], true);
    expect(a.festiveOn()).toBe(true);
  });

  it("開著的分頁到了收起時間也會收掉節日元素", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
    vi.setSystemTime(new Date("2027-01-03T03:59:00+08:00"));
    const a = await load();
    const { computed } = await import("vue");
    const on = computed(() => a.festiveOn());
    a.setXmasMode("on");
    expect(on.value).toBe(true);
    vi.advanceTimersByTime(61_000);
    expect(on.value).toBe(false);
  });

  describe("首頁輪播的活動橫幅", () => {
    let app: App | null = null, host: HTMLElement;
    afterEach(() => { app?.unmount(); app = null; host?.remove(); });
    async function mount() {
      vi.doMock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "board", setSurface: () => {} }));
      vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404, headers: { "Content-Type": "application/json" } })));
      const { i18n } = await import("../src/lib/i18n");
      i18n.global.locale.value = "zh-Hant" as never;
      const BoardCarousel = (await import("../src/components/BoardCarousel.vue")).default;
      const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:p(.*)*", component: { render: () => null } }] });
      await router.push("/"); await router.isReady();
      host = document.body.appendChild(document.createElement("div"));
      app = createApp({ components: { BoardCarousel }, template: `<BoardCarousel :hero="true" :campaigns="true"><aside class="hero-x" /></BoardCarousel>` });
      app.use(router).use(i18n).mount(host);
      for (let i = 0; i < 8; i++) { await nextTick(); await new Promise((r) => setTimeout(r, 0)); }
    }

    it("開關開著、時間窗內：沒擁有主題也有聖誕季這一張，連到通行證", async () => {
      at("2026-12-22T12:00:00+08:00");
      const a = await load();
      a.setOwned([]);
      a.setXmasMode("on");
      await mount();
      const card = host.querySelector<HTMLAnchorElement>('[data-slide="xmas2026"] a')!;
      expect(card.getAttribute("href")).toBe("/pass");
      expect(card.querySelector("img")?.getAttribute("src")).toBe("/skins/xmas/red/kv.webp");
      expect(card.textContent).toContain("綺夢社聖誕季");
      // 最後一個營業日是 12/31（星星收集到 1/1 04:00）
      expect(card.textContent).toMatch(/12\/20.*12\/31/);
    });

    it("開關關著或過了收起時間：沒有這一張", async () => {
      at("2026-12-22T12:00:00+08:00");
      const a = await load();
      await mount();
      expect(host.querySelector('[data-slide="xmas2026"]')).toBeNull();
      app!.unmount(); host.remove();
      vi.setSystemTime(new Date("2027-01-03T05:00:00+08:00"));
      a.setXmasMode("on");
      await mount();
      expect(host.querySelector('[data-slide="xmas2026"]')).toBeNull();
    });
  });
});
