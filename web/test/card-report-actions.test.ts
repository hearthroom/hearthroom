import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, h, nextTick, type App, type Component } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import CardReportCase from "../src/components/CardReportCase.vue";
import CardReportControl from "../src/components/CardReportControl.vue";
import ConfirmDialog from "../src/components/ConfirmDialog.vue";
import { ApiError } from "../src/lib/api";
import { settleConfirm } from "../src/lib/confirm";
import { i18n } from "../src/lib/i18n";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../src/lib/community", async (original) => ({
  ...await original<object>(),
  communityRequest: request,
}));
vi.mock("../src/lib/session", () => ({
  useSession: () => ({ me: { accountNumId: 2 }, ready: true, accessToken: async () => "test-session" }),
}));

let app: App | undefined;
let host: HTMLElement | undefined;
const reportCase = {
  id: "group", cardId: 123, names: { zh: "測試卡" }, revision: 1,
  count: 1, players: 1, assigned: true, mine: true, assignee: "Reviewer",
  dueAt: 1_700_000_000_000, closedAt: null, actions: [], reports: [],
};

async function mount(component: Component, props: Record<string, unknown>) {
  host = document.body.appendChild(document.createElement("div"));
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/:pathMatch(.*)*", component: { render: () => null } }],
  });
  await router.push("/review/cards");
  app = createApp({ render: () => [h(component, props), h(ConfirmDialog)] });
  app.use(i18n).use(router).mount(host);
  return router;
}

function get<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing ${selector}`);
  return element;
}

function fill(selector: string, text: string) {
  const field = get<HTMLTextAreaElement>(selector);
  field.value = text;
  field.dispatchEvent(new Event("input"));
  return field;
}

const closeSelector = ".report-case button[type=submit]";
const casePath = "/moderation/card-reports/group";
const closeCalls = () => request.mock.calls.filter(([path]) => path === casePath + "/close");

async function fillCase() {
  await vi.waitFor(() => expect(document.querySelector(closeSelector)).not.toBeNull());
  get<HTMLInputElement>("input[value=upheld]").click();
  fill(".report-case textarea[required]", "Checked this sample.");
  await nextTick();
  return get<HTMLButtonElement>(closeSelector);
}

afterEach(() => {
  settleConfirm(false);
  app?.unmount();
  host?.remove();
  request.mockReset();
  vi.restoreAllMocks();
});

describe("card report confirmation and retry", () => {
  it.each(["Escape", "return button"])("restores the close button after %s", async (dismissWith) => {
    request.mockResolvedValue(reportCase);
    await mount(CardReportCase, { cardId: "123", groupId: "group" });
    const close = await fillCase();
    close.focus();
    close.click();
    await vi.waitFor(() => expect(document.activeElement).toBe(get("[data-cancel]")));
    expect(close.disabled).toBe(false);
    const dialog = get("[role=alertdialog]");
    get("form.report-case").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await nextTick();
    expect(get("[role=alertdialog]")).toBe(dialog);
    expect(document.activeElement).toBe(get("[data-cancel]"));
    if (dismissWith === "Escape") document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    else get("[data-cancel]").click();
    await vi.waitFor(() => expect(document.activeElement).toBe(close));
    expect(closeCalls()).toHaveLength(0);
    expect(get<HTMLTextAreaElement>(".report-case textarea[required]").value).toBe("Checked this sample.");
  });

  it("unlocks a rejected closure, reloads its revision and confirms again", async () => {
    let rejectClose!: (error: Error) => void;
    const pendingClose = new Promise<never>((_, reject) => { rejectClose = reject; });
    let current = reportCase;
    request.mockImplementation((path: string, _token: string, method?: string) => {
      if (method !== "POST") return Promise.resolve(current);
      if (path !== casePath + "/close") throw new Error(`Unexpected POST ${path}`);
      if (closeCalls().length === 1) return pendingClose;
      return Promise.resolve({ ...current, closedAt: 1_700_000_000_001 });
    });
    const router = await mount(CardReportCase, { cardId: "123", groupId: "group" });
    const close = await fillCase();
    close.click();
    await vi.waitFor(() => expect(document.querySelector("[data-confirm]")).not.toBeNull());
    get("[data-confirm]").click();
    await vi.waitFor(() => expect(closeCalls()).toHaveLength(1));
    await vi.waitFor(() => expect(close.disabled).toBe(true));
    get("form.report-case").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(closeCalls()).toHaveLength(1);
    expect(closeCalls()[0][3]).toMatchObject({ revision: 1, note: "Checked this sample." });

    current = { ...reportCase, revision: 2, count: 2, players: 2 };
    rejectClose(new ApiError(409, "", "card_report_close_conflict"));
    await vi.waitFor(() => expect(close.disabled).toBe(false));
    expect(get("[role=alert]").textContent).toContain(i18n.global.t("cardReports.closeConflict"));
    get("[role=alert] button").click();
    await vi.waitFor(() => expect(get(".report-context").textContent).toContain(i18n.global.t("cardReports.context", { count: 2 }, 2)));
    await vi.waitFor(() => expect(close.disabled).toBe(false));
    expect(get<HTMLTextAreaElement>(".report-case textarea[required]").value).toBe("Checked this sample.");
    close.click();
    await vi.waitFor(() => expect(document.querySelector("[data-confirm]")).not.toBeNull());
    get("[data-confirm]").click();
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe("/review/card-reports"));
    expect(closeCalls()).toHaveLength(2);
    expect(closeCalls()[1][3]).toMatchObject({ revision: 2, note: "Checked this sample." });
    expect(closeCalls()[1][3].operationId).not.toBe(closeCalls()[0][3].operationId);
  });

  it.each([false, true])("reuses the timed-out operation when no receipt exists (reopen: %s)", async (reopen) => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
    const sends = () => request.mock.calls.filter(([, , method]) => method === "POST");
    request.mockImplementation((_path: string, _token: string, method?: string, _body?: unknown, signal?: AbortSignal) => {
      if (method !== "POST") return Promise.resolve({ reasons: ["tags"], reported: [], versionToken: "version" });
      if (sends().length === 1) return new Promise<never>((_, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
      return Promise.resolve({ id: "receipt", createdAt: 1_700_000_000_000, reason: "tags" });
    });
    await mount(CardReportControl, { cardId: "123" });
    const entry = "[data-testid=card-report-entry]";
    await vi.waitFor(() => expect(document.querySelector(entry)).not.toBeNull());
    get(entry).click();
    await vi.waitFor(() => expect(document.querySelector("#card-report-reason")).not.toBeNull());
    const chooser = get<HTMLButtonElement>("#card-report-reason");
    await vi.waitFor(() => expect(chooser.disabled).toBe(false));
    chooser.click();
    await nextTick();
    get("[role=option]").click();
    const note = fill("#card-report-note", "Please check the tags.");
    const form = get("form.card-report-form");
    const submit = get<HTMLButtonElement>("form.card-report-form button[type=submit]");
    await nextTick();
    submit.click();
    await vi.waitFor(() => expect(sends()).toHaveLength(1));
    expect(timeout).toHaveBeenCalledWith(8000);
    expect(sends()[0][4]).toBe(deadline.signal);
    expect(submit.disabled).toBe(true);
    expect(note.disabled).toBe(true);
    expect(chooser.disabled).toBe(true);
    expect(submit.textContent).toContain(i18n.global.t("cardReports.sending"));
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(sends()).toHaveLength(1);

    deadline.abort(new DOMException("No response", "TimeoutError"));
    await vi.waitFor(() => expect(submit.disabled).toBe(false));
    expect(note.value).toBe("Please check the tags.");
    expect(form.querySelector("[role=alert]")?.textContent).toContain(i18n.global.t("cardReports.unconfirmed"));
    if (reopen) {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await vi.waitFor(() => expect(document.querySelector("form.card-report-form")).toBeNull());
      get(entry).click();
      await vi.waitFor(() => expect(get<HTMLButtonElement>("form.card-report-form button[type=submit]").disabled).toBe(false));
      expect(get<HTMLTextAreaElement>("#card-report-note").value).toBe("Please check the tags.");
    }
    get("form.card-report-form button[type=submit]").click();
    await vi.waitFor(() => expect(document.querySelector("[data-testid=card-report-receipt-action]")).not.toBeNull());
    expect(sends()).toHaveLength(2);
    expect(sends()[1][3]).toEqual(sends()[0][3]);
  });

  it.each(["reopen", "reload", "edited draft", "updated version"])("reconciles a lost reply against the current version on %s", async (path) => {
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
    const receipt = { id: "accepted", createdAt: 1_700_000_000_000, reason: "other" };
    const sends = () => request.mock.calls.filter(([, , method]) => method === "POST");
    let versionToken = "first";
    let reported: typeof receipt[] = [];
    request.mockImplementation((_path: string, _token: string, method?: string, _body?: unknown, signal?: AbortSignal) => {
      if (method !== "POST") return Promise.resolve({ reasons: ["other", "tags"], reported, versionToken });
      return new Promise<never>((_, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    });
    await mount(CardReportControl, { cardId: "123" });
    const entry = "[data-testid=card-report-entry]";
    const chooser = "#card-report-reason";
    const note = "#card-report-note";
    const submit = "form.card-report-form button[type=submit]";
    await vi.waitFor(() => expect(document.querySelector(entry)).not.toBeNull());
    get(entry).click();
    await vi.waitFor(() => expect(get<HTMLButtonElement>(chooser).disabled).toBe(false));
    get(chooser).click();
    await nextTick();
    get("[role=option]").click();
    fill(note, "The first report reached the Worker.");
    await nextTick();
    get(submit).click();
    await vi.waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0][3]).toMatchObject({ reason: "other", versionToken: "first" });
    reported = [receipt];
    deadline.abort(new DOMException("No response", "TimeoutError"));
    await vi.waitFor(() => expect(get<HTMLButtonElement>(submit).disabled).toBe(false));

    if (path === "updated version") {
      versionToken = "second";
      reported = [];
    }
    if (path === "edited draft") fill(note, "A newly edited draft.");
    if (path === "reopen") {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await vi.waitFor(() => expect(document.querySelector(note)).toBeNull());
      get(entry).click();
    } else {
      get("form.card-report-form [role=alert] + button").click();
    }

    if (path === "updated version") {
      await vi.waitFor(() => expect(get("[role=alert]").textContent).toContain(i18n.global.t("cardReports.changed")));
      expect(document.querySelector("[data-testid=card-report-receipt-action]")).toBeNull();
      expect(get<HTMLTextAreaElement>(note).value).toBe("The first report reached the Worker.");
      expect(get(chooser).textContent).toContain(i18n.global.t("cardReports.chooseReason"));
    } else {
      const action = "[data-testid=card-report-receipt-action]";
      await vi.waitFor(() => expect(document.activeElement).toBe(get(action)));
      expect(get("[data-testid=card-report-sheet]").textContent).toContain(i18n.global.t("cardReports.received"));
      expect(get<HTMLAnchorElement>("[data-testid=card-report-sheet] a").pathname).toBe("/mine/reports");
      get(action).click();
      await nextTick();
      get(entry).click();
      await vi.waitFor(() => expect(get<HTMLButtonElement>(chooser).disabled).toBe(false));
      expect(get<HTMLTextAreaElement>(note).value).toBe(path === "edited draft" ? "A newly edited draft." : "");
      get(chooser).click();
      await nextTick();
      const options = [...document.querySelectorAll<HTMLButtonElement>("[role=option]")];
      expect(options.map(option => option.disabled)).toEqual([true, false]);
    }
    expect(sends()).toHaveLength(1);
  });
});

it("confirms an overdue takeover and posts the revision that was displayed", async () => {
  request.mockResolvedValueOnce({...reportCase,mine:false,canTakeOver:true}).mockResolvedValueOnce(reportCase);
  await mount(CardReportCase,{cardId:"123",groupId:"group"});
  await vi.waitFor(()=>expect(document.querySelector("[data-takeover]")).not.toBeNull());
  get<HTMLButtonElement>("[data-takeover]").click();
  await nextTick();
  expect(request).toHaveBeenCalledTimes(1);
  settleConfirm(true);
  await vi.waitFor(()=>expect(request).toHaveBeenCalledWith(casePath+"/claim","test-session","POST",expect.objectContaining({revision:1})));
  expect(document.querySelector(closeSelector)).not.toBeNull();
});

describe("sealed report editions", () => {
  const options = {cardId:"123",groupId:"group",v2:true};
  const first = {id:"a",version:"v1",reason:"minor",createdAt:reportCase.dueAt,dueAt:reportCase.dueAt};
  const data = {...reportCase,reports:[first,{...first,id:"b",version:""}]};
  const unavailable = {cardId:123,reportGroupId:"group",reportId:"b",availability:"unavailable",detail:null,actions:[]};
  it.each([undefined,{id:"active",cardId:123,status:"applying",version:"current",expectedEpoch:4}])("allows closure on a missing edition after another report was denied (proposal %j)",async(proposal)=>{
    request.mockResolvedValueOnce(data).mockRejectedValueOnce(new ApiError(403,"denied")).mockResolvedValueOnce({...unavailable,proposal});
    await mount(CardReportCase,options);
    await vi.waitFor(()=>expect(document.querySelector(".reader [role=alert]")).toBeTruthy());
    expect(document.querySelector(closeSelector)).toBeNull();
    get<HTMLButtonElement>(".report-case__actions button:nth-child(2)").click();
    await vi.waitFor(()=>expect(document.querySelector(closeSelector)).toBeTruthy());
    expect(request.mock.calls.at(-1)?.[0]).toBe(casePath+"/reports/b/detail");
    expect(document.querySelector("[data-propose]")).toBeNull();
  });
  it("rechecks ownership after confirming closure when another reviewer took over",async()=>{
    const current={...data,reports:[data.reports[1]]};
    request.mockResolvedValueOnce(current).mockResolvedValueOnce(unavailable)
      .mockImplementation(async(path:string)=>path.endsWith("/detail")?unavailable:{...current,mine:false,revision:2,formerHandler:true});
    await mount(CardReportCase,options);
    (await fillCase()).click();
    await nextTick();
    settleConfirm(true);
    await vi.waitFor(()=>expect(request.mock.calls.length).toBeGreaterThan(2));
    expect(closeCalls()).toHaveLength(0);
    expect(document.querySelector(closeSelector)).toBeNull();
  });
});
