/**
 * API 參考的呈現：規格檔攤成分組與端點，點標題展開參數表與回應，$ref 解得開、環不會無限展開。
 */
import { describe, expect, it } from "vitest";
import { createApp, nextTick } from "vue";
import ApiReference from "../src/components/ApiReference.vue";
import apiReferenceSource from "../src/components/ApiReference.vue?raw";
import schemaTreeSource from "../src/components/SchemaTree.vue?raw";
import { ENGLISH_API_COPY } from "../src/lib/developer-docs";
import { endpointId, groupByTag, typeLabel, type OpenApiDocument } from "../src/lib/openapi";

const doc: OpenApiDocument = {
  openapi: "3.1.0",
  info: { title: "T", version: "1" },
  tags: [{ name: "Roles" }, { name: "Identity" }],
  security: [{ userToken: [] }],
  paths: {
    "/open/v1/role/detail": {
      get: {
        summary: "Card detail",
        tags: ["Roles"],
        security: [],
        parameters: [{ name: "roleId", in: "query", required: true, schema: { type: "string", format: "uuid" }, description: "Card id" }],
        responses: { "200": { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/Role" } } } } },
      },
    },
    "/open/v1/me": { get: { summary: "Who am I", tags: ["Identity"], responses: { "200": { description: "ok" } } } },
  },
  components: {
    securitySchemes: { userToken: { type: "http", scheme: "bearer", description: "User token" } },
    schemas: {
      Role: {
        type: "object",
        required: ["characterRoleId"],
        properties: {
          characterRoleId: { type: "string", description: "id" },
          tags: { type: "array", items: { type: "string" } },
          parent: { $ref: "#/components/schemas/Role", description: "cycle" },
        },
      },
    },
  },
};

describe("openapi helpers", () => {
  it("按 tag 分組，順序照宣告；端點錨點穩定", () => {
    const groups = groupByTag(doc);
    expect(groups.map((g) => g.name)).toEqual(["Roles", "Identity"]);
    expect(groups[0]!.endpoints[0]!.id).toBe("get-role-detail");
    expect(endpointId("post", "/open/v1/worldbook/{worldbookId}/document")).toBe("post-worldbook-worldbookid-document");
  });
  it("型別標籤：$ref 名、陣列、格式", () => {
    expect(typeLabel(doc, { $ref: "#/components/schemas/Role" })).toBe("Role");
    expect(typeLabel(doc, { type: "array", items: { type: "string" } })).toBe("string[]");
    expect(typeLabel(doc, { type: "string", format: "uuid" })).toBe("string (uuid)");
  });
});

describe("ApiReference", () => {
  it("端點與回應說明的長字串可換行，請求與回應的巢狀結構各自只在最外層捲動", async () => {
    const roles = { type: "array", items: { $ref: "#/components/schemas/Role" } };
    const description = "emptyFind|ruleReplace|rulesTotal|ruleTargets|ruleCssDialect|sharedState|openingPage|cardCss";
    const data: OpenApiDocument = {
      ...doc,
      paths: {
        "/open/v1/roles": {
          post: {
            description,
            requestBody: { content: { "application/json": { schema: { oneOf: [roles] } } } },
            responses: { "200": { description, content: { "application/json": { schema: { properties: { roles } } } } } },
          },
        },
      },
    };
    // Vitest 不會自動載入元件樣式，這裡驗證實際套用的換行與捲動規則。
    const style = document.createElement("style");
    style.textContent = [apiReferenceSource, schemaTreeSource]
      .map(source => source.match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1]).join("\n");
    document.head.appendChild(style);
    const el = document.body.appendChild(document.createElement("div"));
    const app = createApp(ApiReference, { doc: data });
    try {
      app.mount(el);
      el.querySelector<HTMLElement>(".ep__head")!.click();
      await nextTick();
      for (const selector of [".ep__desc", ".ep__status"]) {
        expect(getComputedStyle(el.querySelector(selector)!).overflowWrap).toBe("anywhere");
      }
      const roots = [...el.querySelectorAll(".ep__body > .st, .ep__resp > .st")];
      expect(roots.map(root => root.querySelectorAll("table").length)).toEqual([1, 2]);
      for (const root of roots) {
        expect(getComputedStyle(root).overflowX).toBe("auto");
        for (const child of root.querySelectorAll(".st")) {
          expect(getComputedStyle(child).overflowX).not.toMatch(/auto|scroll/);
        }
      }
    } finally { app.unmount(); el.remove(); style.remove(); }
  });

  it("列出端點；點標題展開參數表與回應；沒憑證的標「no auth」；環狀 $ref 停在名字", async () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const app = createApp(ApiReference, { doc });
    app.mount(el);
    await nextTick();
    const heads = [...el.querySelectorAll("h3.ep__head")];
    expect(heads).toHaveLength(2);
    expect(el.querySelector("#get-role-detail .ep__auth-chip")?.textContent).toBe("no auth");
    expect(el.querySelector("#get-me .ep__auth-chip")?.textContent).toBe("userToken");
    expect(el.querySelector(".ep__body")).toBeNull();
    (heads[0] as HTMLElement).click();
    await nextTick();
    const body = el.querySelector(".ep__body")!;
    expect(body.querySelector(".ep__params")?.textContent).toContain("roleId");
    expect(body.querySelector(".ep__params")?.textContent).toContain("string (uuid)");
    // 回應的 $ref 解開成欄位表；自引用那一列不再往下畫
    expect(body.textContent).toContain("characterRoleId");
    expect(body.textContent).toContain("string[]");
    expect(body.querySelectorAll(".st__cycle").length).toBe(1);
    app.unmount();
    el.remove();
  });
});


describe("multiple references", () => {
  it("renders HEAD operations and prefixes every anchor and deep link", async () => {
    const data: OpenApiDocument = { ...doc, 'x-notes': {}, paths: { '/u/{uid}/{path}': {
      head: { summary: 'Inspect a media alias', responses: { '302': { description: 'Redirect' } } },
    } } };
    const el = document.createElement('div');
    document.body.appendChild(el);
    window.location.hash = '#integration-head-u-uid-path';
    const app = createApp(ApiReference, { doc: data, idPrefix: 'integration-' });
    try {
      app.mount(el);
      await nextTick();
      expect(el.querySelector('#integration-head-u-uid-path')).not.toBeNull();
      expect(el.querySelector('.ep__body')?.textContent).toContain('302');
      expect(el.querySelector('#integration-notes')).not.toBeNull();
      expect(el.querySelector('#integration-security-schemes')).not.toBeNull();
      expect([...el.querySelectorAll('[id]')].every(e => e.id.startsWith('integration-'))).toBe(true);
    } finally { app.unmount(); el.remove(); window.location.hash = ''; }
  });
});

it('localizes reference controls, tag labels and nested schema labels without changing anchors', async () => {
  const el = document.createElement('div'); document.body.appendChild(el);
  const app = createApp(ApiReference, { doc,
    copy: { ...ENGLISH_API_COPY, noAuth: '無須驗證', parameters: '參數', name: '名稱', location: '位置', type: '型別', constraints: '限制', description: '說明', field: '欄位', required: '必填', responses: '回應', security: '驗證方式' },
    translate: (s: string) => s === 'Roles' ? '角色卡' : s,
  });
  try {
    app.mount(el); await nextTick();
    expect(el.querySelector('#tag-roles')?.textContent).toBe('角色卡');
    expect(el.querySelector('#get-role-detail .ep__auth-chip')?.textContent).toBe('無須驗證');
    (el.querySelector('#get-role-detail') as HTMLElement).click(); await nextTick();
    expect(el.querySelector('.ep__params th')?.textContent).toBe('名稱');
    expect(el.querySelector('.st__table th')?.textContent).toBe('欄位');
    expect(el.querySelector('#security-schemes')?.textContent).toBe('驗證方式');
    expect(el.textContent).toContain('characterRoleId');
  } finally { app.unmount(); el.remove(); }
});
