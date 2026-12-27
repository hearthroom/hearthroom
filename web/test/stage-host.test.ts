/**
 * 沙箱殼的位址：正式站給每張卡一個子網域，標籤一律小寫（瀏覽器與 postMessage 的 origin 都是小寫）；
 * 不合 DNS 標籤的 roleId 與非正式站退回同站 opaque 殼。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchCardSaves, fetchSandboxSources, putCardSave, registerPlayWindow, writeCardSave, writeCardSaveChecked } from '../src/lib/api';
import { i18n } from '../src/lib/i18n';

vi.mock("../src/lib/api", () => ({ fetchCardSaves: vi.fn(), putCardSave: vi.fn(), deleteCardSave: vi.fn(), fetchSandboxSources: vi.fn(), registerPlayWindow: vi.fn(), writeCardSave: vi.fn(), writeCardSaveChecked: vi.fn() }));

const session = { accessToken: async () => "t" } as unknown as Parameters<typeof import("../src/lib/stage-host").sandboxOptions>[1];

describe("sandboxOptions", () => {
  beforeEach(() => vi.resetAllMocks());
  it('prefetches saved state before handshake and consumes it only once', async () => {
    const { sandboxOptions } = await import('../src/lib/stage-host');
    let finish!: (value: Awaited<ReturnType<typeof fetchCardSaves>>) => void;
    vi.mocked(fetchCardSaves).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const o = sandboxOptions('localhost', session, 'arkolink');
    const prefetch = o.prefetch('role');
    await vi.waitFor(() => expect(fetchCardSaves).toHaveBeenCalledWith('role', 't', 'arkolink'));
    const load = o.saves.load('role');
    finish({ saves: { checkpoint: 7 }, versions: null });
    await prefetch;
    await expect(load).resolves.toEqual({ checkpoint: 7 });
    expect(fetchCardSaves).toHaveBeenCalledTimes(1);
    vi.mocked(fetchCardSaves).mockResolvedValueOnce({ saves: { checkpoint: 8 }, versions: null });
    await expect(o.saves.load('role')).resolves.toEqual({ checkpoint: 8 });
  });

  it('搬過的沙箱卡：舊版本清單跟存檔一起先問，掛殼時接同一趟；重新掛殼才重問', async () => {
    localStorage.clear();
    const { sandboxOptions } = await import('../src/lib/stage-host');
    vi.mocked(fetchCardSaves).mockResolvedValue({ saves: {}, versions: null });
    vi.mocked(fetchSandboxSources).mockResolvedValue(['older']);
    const o = sandboxOptions('sukisuki.ai', session, 'arkolink', false, false, () => '100216');
    // 沒搬過：不替一般卡多一次查詢
    await o.prefetch('live');
    expect(fetchSandboxSources).not.toHaveBeenCalled();
    o.legacyDone('live', ['https://clive.sukisuki.ai']);
    await o.prefetch('live');
    expect(fetchSandboxSources).toHaveBeenCalledTimes(1);
    expect((await o.legacy('live')).map(s => s.origin)).toEqual(['https://colder.sukisuki.ai']);
    expect(fetchSandboxSources).toHaveBeenCalledTimes(1);
    await o.legacy('live');
    expect(fetchSandboxSources).toHaveBeenCalledTimes(2);
  });

  it('does not reuse another token, role, or state from before a write', async () => {
    const { sandboxOptions } = await import('../src/lib/stage-host');
    let token = 'first';
    const o = sandboxOptions('localhost', { accessToken: async () => token }, 'arkolink');
    vi.mocked(fetchCardSaves).mockResolvedValue({ saves: { old: true }, versions: null });
    await o.prefetch('role');
    token = 'second';
    vi.mocked(fetchCardSaves).mockResolvedValue({ saves: { current: true }, versions: null });
    await expect(o.saves.load('role')).resolves.toEqual({ current: true });
    expect(fetchCardSaves).toHaveBeenLastCalledWith('role', 'second', 'arkolink');
    await o.prefetch('role');
    await o.saves.load('other-role');
    expect(fetchCardSaves).toHaveBeenLastCalledWith('other-role', 'second', 'arkolink');
    await o.prefetch('role');
    await o.saves.set('role', 'checkpoint', 9);
    expect(putCardSave).toHaveBeenCalled();
    const before = vi.mocked(fetchCardSaves).mock.calls.length;
    await o.saves.load('role');
    expect(fetchCardSaves).toHaveBeenCalledTimes(before + 1);
  });

  it('同一頁離開再進來：先等這張卡還在路上的存檔，才不會讀到舊的又把它蓋掉', async () => {
    vi.useFakeTimers();
    try {
      const { sandboxOptions, stageToasts } = await import('../src/lib/stage-host');
      const o = sandboxOptions('localhost', session, 'arkolink');
      const later = (ms: number, fail = false) => new Promise<void>((done, no) => setTimeout(() => (fail ? no(new Error('offline')) : done()), ms));
      const toasts = () => stageToasts.list.length;
      stageToasts.list = [];
      let versioned = false;
      const reopen = async (writes: Promise<void>[], role = 'role') => {
        vi.mocked(fetchCardSaves).mockReset().mockResolvedValue({ saves: { checkpoint: 'new' }, versions: null });
        for (const write of writes) { vi.mocked(putCardSave).mockReturnValueOnce(write); o.saves.set('role', 'checkpoint', 1).catch(() => {}); }
        const from = Date.now(); let read = 0;
        const load = (role === 'role' && versioned ? o.saves.versions!.open(role).then(({ saves }) => saves) : o.saves.load(role)).then((saves) => { read = Date.now() - from; return saves; });
        await vi.advanceTimersByTimeAsync(900);
        const early = toasts();
        await vi.advanceTimersByTimeAsync(9100);
        await expect(load).resolves.toEqual({ checkpoint: 'new' });
        const shown = toasts() > 0 || early > 0; stageToasts.list = [];
        return { read, shown };
      };
      expect(await reopen([])).toEqual({ read: 0, shown: false });
      expect(await reopen([later(500)])).toEqual({ read: 500, shown: false });
      expect((await reopen([later(300), later(700)])).read).toBe(700);
      expect((await reopen([later(500, true)])).read).toBe(500);
      versioned = true;
      expect((await reopen([later(500)])).read).toBe(500);
      // 別張卡的不等；卡住的最多等 4 秒
      expect((await reopen([later(500)], 'other-role')).read).toBe(0);
      expect((await reopen([later(60_000)])).read).toBe(4000);
    } finally { vi.useRealTimers(); }
  });

  it('等這張卡的存檔超過 1 秒，畫面說正在讀取', async () => {
    vi.useFakeTimers();
    try {
      const { sandboxOptions, stageToasts } = await import('../src/lib/stage-host');
      const o = sandboxOptions('localhost', session, 'arkolink');
      stageToasts.list = [];
      vi.mocked(fetchCardSaves).mockResolvedValue({ saves: {}, versions: null });
      vi.mocked(putCardSave).mockReturnValueOnce(new Promise((done) => setTimeout(done, 1500)));
      void o.saves.set('role', 'checkpoint', 1); void o.saves.load('role');
      await vi.advanceTimersByTimeAsync(990); expect(stageToasts.list).toEqual([]);
      await vi.advanceTimersByTimeAsync(20); expect(stageToasts.list.map(({ text }) => text)).toEqual([i18n.global.t('play.readingSave')]);
      await vi.advanceTimersByTimeAsync(500); expect(stageToasts.list).toEqual([]);
      await vi.advanceTimersByTimeAsync(10_000);
    } finally { vi.useRealTimers(); }
  });

  it('retries a failed prefetch at handshake instead of inventing empty saves', async () => {
    const { sandboxOptions } = await import('../src/lib/stage-host');
    const o = sandboxOptions('localhost', session);
    vi.mocked(fetchCardSaves).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ saves: { checkpoint: 7 }, versions: null });
    await o.prefetch('role');
    await expect(o.saves.load('role')).resolves.toEqual({ checkpoint: 7 });
    expect(fetchCardSaves).toHaveBeenCalledTimes(2);
  });
  it('retries a read the site could not answer, and gives up on a refusal at once', async () => {
    vi.useFakeTimers();
    try {
      const { sandboxOptions } = await import('../src/lib/stage-host');
      const o = sandboxOptions('localhost', session, 'arkolink');
      const down = Object.assign(new Error('temporarily_unavailable'), { status: 503 });
      vi.mocked(fetchCardSaves).mockRejectedValueOnce(down).mockRejectedValueOnce(down).mockResolvedValueOnce({ saves: { checkpoint: 7 }, versions: null });
      const read = o.saves.load('role');
      await vi.runAllTimersAsync();
      await expect(read).resolves.toEqual({ checkpoint: 7 });
      expect(fetchCardSaves).toHaveBeenCalledTimes(3);

      vi.mocked(fetchCardSaves).mockReset().mockRejectedValue(down);
      const failed = o.saves.load('role').catch((e: unknown) => e);
      await vi.runAllTimersAsync();
      await expect(failed).resolves.toBe(down);
      expect(fetchCardSaves).toHaveBeenCalledTimes(3);

      const refused = Object.assign(new Error('unauthorized'), { status: 401 });
      vi.mocked(fetchCardSaves).mockReset().mockRejectedValue(refused);
      await expect(o.saves.load('role')).rejects.toBe(refused);
      expect(fetchCardSaves).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
  it('playing window: registers and writes with the conversation and window, and drops the prefetched saves', async () => {
    const { sandboxOptions } = await import('../src/lib/stage-host');
    const o = sandboxOptions('localhost', session, 'arkolink');
    vi.mocked(fetchCardSaves).mockResolvedValue({ saves: { checkpoint: 1 }, versions: null });
    await o.prefetch('role');
    vi.mocked(registerPlayWindow)
      .mockResolvedValueOnce({ saves: { checkpoint: 2 }, versions: { checkpoint: 'v2' } })
      .mockResolvedValueOnce(null);
    await expect(o.saves.windows.register('role', 'conv', 'w1', 5)).resolves.toEqual({ checkpoint: 2 });
    expect(registerPlayWindow).toHaveBeenCalledWith('role', 'conv', 'w1', 5, 't', 'arkolink');
    const readsBeforeOpen = vi.mocked(fetchCardSaves).mock.calls.length;
    await expect(o.saves.versions.open('role')).resolves.toEqual({ saves: { checkpoint: 2 }, versions: { checkpoint: 'v2' } });
    expect(fetchCardSaves).toHaveBeenCalledTimes(readsBeforeOpen);
    await expect(o.saves.windows.register('role', 'conv', 'w0', 4)).resolves.toBeNull();
    const reads = vi.mocked(fetchCardSaves).mock.calls.length;
    await o.saves.load('role');
    expect(fetchCardSaves).toHaveBeenCalledTimes(reads + 1);
    const writer = { conversationId: 'conv', window: 'w1', seq: 3 };
    await o.saves.windows.write('role', 'checkpoint', { remove: true }, writer);
    expect(writeCardSave).toHaveBeenCalledWith('role', 'checkpoint', { remove: true }, writer, 't', 'arkolink');
    vi.mocked(writeCardSaveChecked).mockResolvedValueOnce({ result: 'ok', saves: { checkpoint: 3 }, versions: { checkpoint: 'v3' } });
    await o.saves.versions.write('role', 'checkpoint', { value: 3, rev: 'v3' }, ['v2'], { keepalive: true, writer });
    expect(writeCardSaveChecked).toHaveBeenCalledWith('role', 'checkpoint', { value: 3, rev: 'v3' }, ['v2'], true, 't', 'arkolink', writer);
  });
  it('playing window: guests and reviews never reach the site', async () => {
    const { sandboxOptions } = await import('../src/lib/stage-host');
    const guest = sandboxOptions('localhost', { accessToken: async () => null }, 'arkolink', true);
    await expect(guest.saves.windows.register()).resolves.toEqual({});
    await expect(guest.saves.windows.write()).resolves.toBeUndefined();
    const review = sandboxOptions('localhost', session, 'arkolink', false, true);
    await review.saves.windows.write('window-review', 'a', { value: { turn: 1 } });
    await expect(review.saves.windows.register('window-review')).resolves.toEqual({ a: { turn: 1 } });
    await review.saves.windows.write('window-review', 'a', { remove: true });
    await expect(review.saves.load('window-review')).resolves.toEqual({});
    expect(registerPlayWindow).not.toHaveBeenCalled(); expect(writeCardSave).not.toHaveBeenCalled();
  });
  it('遊客（owner 2026-10-10）：存檔讀到空的、寫的不留，不打存檔 API 也不丟錯給作者腳本', async () => {
    const { sandboxOptions } = await import('../src/lib/stage-host');
    const o = sandboxOptions('localhost', { accessToken: async () => null }, 'arkolink', true);
    await o.prefetch('role');
    await expect(o.saves.load('role')).resolves.toEqual({});
    await expect(o.saves.set('role', 'checkpoint', 1)).resolves.toBeUndefined();
    await expect(o.saves.remove('role', 'checkpoint')).resolves.toBeUndefined();
    expect(fetchCardSaves).not.toHaveBeenCalled();
    expect(putCardSave).not.toHaveBeenCalled();
  });
  it('登入的人 token 過期：照舊丟錯，不默默吞掉他的存檔', async () => {
    const { sandboxOptions } = await import('../src/lib/stage-host');
    const o = sandboxOptions('localhost', { accessToken: async () => null }, 'arkolink');
    await expect(o.saves.load('role')).rejects.toThrow('not signed in');
  });
  it("正式站：子網域殼，標籤小寫", async () => {
    const { sandboxOptions } = await import("../src/lib/stage-host");
    const o = sandboxOptions("hearthroom.club", session);
    expect(o.shellUrl("a7A2-b00b")).toBe("https://ca7a2-b00b.hearthroom.club/sandbox/");
    expect(o.origin("a7A2-b00b")).toBe("https://ca7a2-b00b.hearthroom.club");
    expect(sandboxOptions("www.hearthroom.club", session).origin("1")).toBe("https://c1.hearthroom.club");
  });

  it("不合 DNS 標籤的 roleId、或不在正式站 → 同站 opaque 殼", async () => {
    const { sandboxOptions } = await import("../src/lib/stage-host");
    const prod = sandboxOptions("hearthroom.club", session);
    for (const bad of ["a_b", "a.b", "", "x".repeat(63)]) {
      expect(prod.shellUrl(bad), bad).toBe("/sandbox/");
      expect(prod.origin(bad), bad).toBe("null");
    }
    const local = sandboxOptions("localhost", session);
    expect(local.shellUrl("abc")).toBe("/sandbox/");
    expect(local.origin("abc")).toBe("null");
  });
});

for (const root of ['sukisuki.ai', 'sukisuki.chat', 'sukisuki.pro']) {
  it(`uses isolated per-card shells on ${root} and its card app`, async () => {
    const { sandboxOptions } = await import('../src/lib/stage-host');
    for (const host of [root, `www.${root}`, `play.${root}`]) {
      const options = sandboxOptions(host, session);
      expect(options.shellUrl('Role-1')).toBe(`https://crole-1.${root}/sandbox/`);
      expect(options.origin('Role-1')).toBe(`https://crole-1.${root}`);
    }
    expect(sandboxOptions(`${root}.evil.test`, session).origin('1')).toBe('null');
  });
}

it('review saves stay within this document and never read or write ordinary player state',async()=>{
 vi.clearAllMocks();
 const {sandboxOptions}=await import('../src/lib/stage-host');
 const o=sandboxOptions('localhost',session,'arkolink',false,true);
 await o.prefetch('review-role');await o.saves.set('review-role','checkpoint',{turn:2});
 expect(await o.saves.load('review-role')).toEqual({checkpoint:{turn:2}});
 expect(await o.saves.load('another-role')).toEqual({});
 await o.saves.remove('review-role','checkpoint');expect(await o.saves.load('review-role')).toEqual({});
 expect(fetchCardSaves).not.toHaveBeenCalled();expect(putCardSave).not.toHaveBeenCalled();
});

describe("沙箱殼網址跟著卡號（過審換版不換）", () => {
  const OLD = "01a1e626-1f31-7062-8040-6b017cdaeb65";
  const NOW = "01a1e631-b757-781d-bf35-87641b7ea6fe";
  const cardOf = (roleId: string) => (roleId === NOW || roleId === OLD ? "100641" : null);
  beforeEach(() => { vi.resetAllMocks(); localStorage.clear(); });

  it("同一張卡的每一版都是 c<卡號>；對不到卡號、或卡號不是數字，退回這一版自己的 c<roleId>", async () => {
    const { sandboxOptions } = await import("../src/lib/stage-host");
    const o = sandboxOptions("hearthroom.club", session, "arkolink", false, false, cardOf);
    expect(o.origin(NOW)).toBe("https://c100641.hearthroom.club");
    expect(o.shellUrl(OLD)).toBe("https://c100641.hearthroom.club/sandbox/");
    expect(o.origin("other-role")).toBe("https://cother-role.hearthroom.club");
    const roleOnly = sandboxOptions("hearthroom.club", session, "arkolink", false, false, () => OLD);
    expect(roleOnly.origin(NOW)).toBe(`https://c${NOW}.hearthroom.club`);
    expect(sandboxOptions("localhost", session, "arkolink", false, false, cardOf).origin(NOW)).toBe("null");
  });

  it("舊網址：玩家玩過的版本（伺服器回的，新到舊）再加這一版；搬過的不再列", async () => {
    vi.mocked(fetchSandboxSources).mockResolvedValue([NOW, OLD]);
    const { sandboxOptions } = await import("../src/lib/stage-host");
    const o = sandboxOptions("hearthroom.club", session, "arkolink", false, false, cardOf);
    expect(await o.legacy(NOW)).toEqual([
      { shellUrl: `https://c${NOW}.hearthroom.club/sandbox/`, origin: `https://c${NOW}.hearthroom.club` },
      { shellUrl: `https://c${OLD}.hearthroom.club/sandbox/`, origin: `https://c${OLD}.hearthroom.club` },
    ]);
    expect(fetchSandboxSources).toHaveBeenCalledWith(NOW, "t", "arkolink");
    o.legacyDone(NOW, [`https://c${NOW}.hearthroom.club`]);
    expect((await o.legacy(NOW)).map(s => s.origin)).toEqual([`https://c${OLD}.hearthroom.club`]);
    // 玩過的紀錄沒記成（伺服器回空）：這一版的舊網址還是要搬
    vi.mocked(fetchSandboxSources).mockResolvedValue([]);
    localStorage.clear();
    expect((await o.legacy(NOW)).map(s => s.origin)).toEqual([`https://c${NOW}.hearthroom.club`]);
  });

  it("伺服器 3 秒沒回：只搬這一版，不讓 hello 一直等", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(fetchSandboxSources).mockReturnValue(new Promise(() => {}));
      const { sandboxOptions } = await import("../src/lib/stage-host");
      const pending = sandboxOptions("hearthroom.club", session, "arkolink", false, false, cardOf).legacy(NOW);
      await vi.advanceTimersByTimeAsync(3001);
      expect((await pending).map(s => s.origin)).toEqual([`https://c${NOW}.hearthroom.club`]);
    } finally { vi.useRealTimers(); }
  });

  it("卡號對應放在模組層（站內換頁再掛的遊玩頁也讀得到現在這張）：只認設定的那個 roleId", async () => {
    const { sandboxOptions } = await import("../src/lib/stage-host");
    const { setSandboxCard, playingCardOf } = await import("../src/lib/sandbox-card");
    setSandboxCard({ roleId: NOW, number: "100641" });
    expect(playingCardOf(NOW)).toBe("100641");
    expect(playingCardOf(OLD)).toBeNull();
    setSandboxCard({ roleId: "other", number: "100700" });
    const o = sandboxOptions("hearthroom.club", session, "arkolink", false, false, playingCardOf);
    expect(o.origin("other")).toBe("https://c100700.hearthroom.club");
    expect(o.origin(NOW)).toBe(`https://c${NOW}.hearthroom.club`);
    setSandboxCard(null);
    expect(playingCardOf("other")).toBeNull();
  });

  it("遊客只搬這一版、不問伺服器；審核不搬；問不到伺服器也照樣搬這一版", async () => {
    const { sandboxOptions } = await import("../src/lib/stage-host");
    const guest = sandboxOptions("hearthroom.club", { accessToken: async () => null }, "arkolink", true, false, cardOf);
    expect((await guest.legacy(NOW)).map(s => s.origin)).toEqual([`https://c${NOW}.hearthroom.club`]);
    expect(fetchSandboxSources).not.toHaveBeenCalled();
    expect(await sandboxOptions("hearthroom.club", session, "arkolink", false, true, cardOf).legacy(NOW)).toEqual([]);
    vi.mocked(fetchSandboxSources).mockRejectedValue(new Error("offline"));
    const o = sandboxOptions("hearthroom.club", session, "arkolink", false, false, cardOf);
    expect((await o.legacy(NOW)).map(s => s.origin)).toEqual([`https://c${NOW}.hearthroom.club`]);
  });

  it("沒有卡號就沒有搬移（網址還是舊的那一個）", async () => {
    const { sandboxOptions } = await import("../src/lib/stage-host");
    expect(await sandboxOptions("hearthroom.club", session, "arkolink", false, false, () => null).legacy(NOW)).toEqual([]);
  });
});
