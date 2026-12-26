import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { projectPublicContract, publicDocs } from "./public-sandbox-contract.mjs";

const sha = "a".repeat(40);
const contract = {
  name: "hearthroom-sandbox-contract",
  protocolVersion: 2,
  generatedBy: "src/sandbox/__tests__/contract.spec.ts",
  sources: ["src/sandbox/sdk/events.ts"],
  sdk: { context: { source: 'omitted or "card"' } },
  nativeBlocks: { source: "src/common/native-blocks.ts", blocks: ["status"] },
};

test("public contract preserves author fields and omits implementation provenance", () => {
  assert.deepEqual(projectPublicContract(contract, sha), {
    stageCommit: sha,
    name: contract.name,
    protocolVersion: contract.protocolVersion,
    sdk: contract.sdk,
    nativeBlocks: { blocks: ["status"] },
  });
});

test("public snapshot has a fixed Stage version and no implementation references", () => {
  const published = readFileSync(new URL("../web/public/contracts/sandbox-contract.json", import.meta.url), "utf8");
  const result = JSON.parse(published);
  assert.match(result.stageCommit, /^[a-f0-9]{40}$/);
  assert.ok(result.sdk.capabilities.includes("cache.set"));
  assert.doesNotMatch(published, /src\/sandbox\/|provider\/internal\/|internal\/importer\/|"generatedBy"|"sources"/);
});

test("editor opening limits match the public contract without a Stage checkout", () => {
  const snapshot = JSON.parse(readFileSync(new URL("../web/public/contracts/sandbox-contract.json", import.meta.url), "utf8"));
  const editor = JSON.parse(readFileSync(new URL("../web/src/lib/opening-page-limits.json", import.meta.url), "utf8"));
  assert.deepEqual(editor, {
    openingPageMaxBytes: snapshot.provider.openingPageMaxBytes,
    workshopOpeningPageMaxBytes: snapshot.provider.workshopOpeningPageMaxBytes,
  });
});

test("published docs keep the date an item first became available", () => {
  const topic = (title) => ({ id: "saves", title, summary: "" });
  const files = publicDocs({
    topics: { en: [topic("Saves")], "zh-Hant": [topic("存檔")] },
    items: ["method:save.get", "method:save.limits", "error:BUSY"],
    previous: { since: { "method:save.get": "<2026-10-06", "method:gone": "2026-10-08" } },
    render: (since) => [["en/saves.md", since["method:save.limits"]]],
    stageCommit: sha,
    today: "2026-12-26",
  });
  assert.equal(files.get("en/saves.md"), "2026-12-26");
  assert.deepEqual(JSON.parse(files.get("index.json")), {
    stageCommit: sha,
    topics: [{ id: "saves", title: { en: "Saves", "zh-Hant": "存檔" }, summary: { en: "", "zh-Hant": "" } }],
    since: { "method:save.get": "<2026-10-06", "method:save.limits": "2026-12-26" },
  });
});

test("the published docs belong to the published contract and name nothing unreleased", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const contract = JSON.parse(read("../web/public/contracts/sandbox-contract.json"));
  const index = JSON.parse(read("../docs/stage/index.json"));
  assert.equal(index.stageCommit, contract.stageCommit);
  const shut = (contract.unreleased ?? []).filter((id) => /^(?:method|prop|event|error):/.test(id)).map((id) => id.slice(id.indexOf(":") + 1));
  for (const { id, title } of index.topics) for (const locale of Object.keys(title)) {
    const text = read(`../docs/stage/${locale}/${id}.md`);
    // hearthroom.send is not room.send
    for (const name of shut) assert.ok(!new RegExp(`(?<![\\w-])${name.replaceAll(".", "\\.")}(?![\\w-])`).test(text), `${locale}/${id}.md mentions ${name}`);
  }
});
