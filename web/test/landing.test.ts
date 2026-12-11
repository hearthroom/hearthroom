import { describe, expect, it } from "vitest";
import { rootRoutes, router, surfaceOf } from "../src/router";
import BoardPage from "../src/pages/BoardPage.vue";
import RootPage from "../src/pages/RootPage.vue";
import { rootView } from "../src/lib/root-view";
import { BOARD_PATH } from "../src/lib/board-path";
import { gaPage } from "../src/lib/ga4-payload";
import { BOARD_QUERY_KEYS, LANDING_AT_ROOT } from "../../shared/landing-switch";

const visitor = { on: true, member: false, app: false, query: {} };

describe("root split switch", () => {
  it("is on since the owner approved the live page (12/11): the board lives at /discover", () => {
    expect(LANDING_AT_ROOT).toBe(true);
    expect(BOARD_PATH).toBe("/discover");
    expect(router.resolve("/discover").matched.at(-1)?.components?.default).toBe(BoardPage);
    expect(router.resolve("/").matched.at(-1)?.components?.default).toBe(RootPage);
  });

  it("would leave / exactly as the board if switched off again", () => {
    expect(rootRoutes(false)).toEqual([{ path: "", component: BoardPage, meta: { board: true } }]);
    for (const query of [{}, { ref: "abc" }]) expect(rootView({ ...visitor, on: false, query })).toBe("board");
  });

  it("moves the board to /discover when on", () => {
    const routes = rootRoutes(true);
    expect(routes.map((r) => [r.path, r.component])).toEqual([["", RootPage], ["discover", BoardPage]]);
    expect(routes.every((r) => r.meta?.board)).toBe(true);
    expect(surfaceOf("/discover")).toBe("board");
    expect(surfaceOf("/en/discover")).toBe("board");
    expect(gaPage("https://sukisuki.ai/en/discover")).toMatchObject({ page_type: "board", page_location: "https://sukisuki.ai/en/discover" });
  });

  it("shows the landing page only to guests in a browser tab without board parameters", () => {
    expect(rootView(visitor)).toBe("landing");
    expect(rootView({ ...visitor, query: { ref: "abc" } })).toBe("landing");
    expect(rootView({ ...visitor, member: true })).toBe("board");
    expect(rootView({ ...visitor, app: true })).toBe("board");
    for (const key of BOARD_QUERY_KEYS) expect(rootView({ ...visitor, query: { [key]: "x" } }), key).toBe("board");
  });
});

describe("about preview", () => {
  it("has its own surface and page type", () => {
    expect(surfaceOf("/about")).toBe("about");
    expect(surfaceOf("/ko/about")).toBe("about");
    expect(gaPage("https://sukisuki.ai/about")).toMatchObject({ page_type: "about" });
    expect(router.resolve("/en/about").meta).toMatchObject({ landing: true, petAway: true });
  });
});
