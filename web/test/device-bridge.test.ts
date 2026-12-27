/** What may cross between the main site and its device host. The main site's copy can be changed by a card, so every value is checked. */
import { beforeEach, describe, expect, it } from "vitest";
import { acceptedItem, COMPOSER_DRAFT, GUEST_DRAFT, readItems, writeItems } from "../../shared/device-bridge";

const stores = { local: localStorage, session: sessionStorage };
const key = COMPOSER_DRAFT + JSON.stringify(["7", "role-1", "conv-1"]);
const draft = (text: string, savedAt: number) => JSON.stringify({ text, savedAt });
const now = Date.now();
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });

describe("draft bridge", () => {
  it("carries drafts and display preferences, and nothing else", () => {
    localStorage.setItem(key, draft("<b>hi</b>", now));
    localStorage.setItem("hearthroom.mode", "dark");
    localStorage.setItem("hearthroom.card-microphone", '{"7:1":"allowed"}');
    localStorage.setItem("hearthroom.session", "secret");
    localStorage.setItem("lt:activeStream:conv-1", "{}");
    sessionStorage.setItem(GUEST_DRAFT, JSON.stringify({ roleId: "role-1", content: "hello", greetingIndex: 2, savedAt: now }));
    expect(readItems(stores)).toEqual({
      [key]: draft("<b>hi</b>", now), "hearthroom.mode": "dark",
      [GUEST_DRAFT]: JSON.stringify({ roleId: "role-1", content: "hello", greetingIndex: 2, savedAt: now }),
    });
  });

  it.each([
    ["a key it does not know", "hearthroom.card-microphone", "{}"],
    ["a session record", "hearthroom.session", "x"],
    ["a prototype name", "__proto__", "dark"],
    ["a draft key with the wrong shape", COMPOSER_DRAFT + "[1,2,3]", draft("a", now)],
    ["a value outside the list", "hearthroom.mode", "dark\" onload=\"x"],
    ["a theme that is not a name", "hearthroom.theme", "../x"],
    ["text that is not text", key, JSON.stringify({ text: { a: 1 }, savedAt: now })],
    ["text over the limit", key, draft("a".repeat(100_001), now)],
    ["a time in the future", key, draft("a", now + 3_600_000)],
    ["something that is not JSON", key, "nope"],
    ["an opening that is not a number", GUEST_DRAFT, JSON.stringify({ roleId: "r", content: "", greetingIndex: "1", savedAt: now })],
    ["a role that is not an id", GUEST_DRAFT, JSON.stringify({ roleId: "<x>", content: "", greetingIndex: 1, savedAt: now })],
  ])("refuses %s", (_name, name, value) => {
    expect(acceptedItem(name, value)).toBeNull();
    writeItems(stores, { [name]: value });
    expect(localStorage.length + sessionStorage.length).toBe(0);
  });

  it("drops extra fields instead of passing them on", () => {
    expect(acceptedItem(key, JSON.stringify({ text: "a", savedAt: now, html: "<script>" }))).toBe(draft("a", now));
  });

  it("keeps the newer draft whichever side it is on, and removes what the other side removed", () => {
    localStorage.setItem(key, draft("newer", now));
    writeItems(stores, { [key]: draft("older", now - 1000) });
    expect(localStorage.getItem(key)).toBe(draft("newer", now));
    writeItems(stores, { [key]: draft("newest", now + 1) });
    expect(localStorage.getItem(key)).toBe(draft("newest", now + 1));
    writeItems(stores, { [key]: null, "hearthroom.card-microphone": null });
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("ignores a message that is not a list of items", () => {
    for (const bad of [null, 1, "x", undefined]) expect(() => writeItems(stores, bad)).not.toThrow();
    expect(localStorage.length).toBe(0);
  });
});
