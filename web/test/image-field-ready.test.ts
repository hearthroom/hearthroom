import { afterEach, expect, it, vi } from "vitest";
import { createApp, h, nextTick, type App } from "vue";
import { i18n } from "../src/lib/i18n";
import ImageField from "../src/components/editor/ImageField.vue";

let app: App | undefined;
afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.innerHTML = "";
});

type Handlers = {
  pick?: ReturnType<typeof vi.fn>;
  needsName?: ReturnType<typeof vi.fn>;
  update?: ReturnType<typeof vi.fn>;
};

function mountField(handlers: Handlers, ready?: boolean) {
  const root = document.createElement("div");
  document.body.append(root);
  app = createApp({
    render: () =>
      h(ImageField, {
        label: "封面",
        modelValue: "",
        pickLabel: i18n.global.t("editor.image.pick"),
        clearLabel: i18n.global.t("editor.image.clear"),
        uploading: i18n.global.t("editor.image.uploading"),
        libraryLabel: i18n.global.t("editor.image.library"),
        ...(ready === undefined ? {} : { ready }),
        onPick: handlers.pick ?? (() => {}),
        onNeedsName: handlers.needsName ?? (() => {}),
        "onUpdate:modelValue": handlers.update ?? (() => {}),
      }),
  });
  app.use(i18n);
  app.mount(root);
  return root;
}

async function chooseFile(root: HTMLElement, name = "cover.png") {
  const input = root.querySelector<HTMLInputElement>('input[type="file"]')!;
  const file = new File(["synthetic png"], name, { type: "image/png" });
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  input.dispatchEvent(new Event("change"));
  for (let i = 0; i < 6; i++) await nextTick();
  return file;
}

it("uploads immediately when the ready prop is omitted", async () => {
  const pick = vi.fn((_file: File, ok: (url: string) => void) => ok("https://img.test/cover.png"));
  const needsName = vi.fn();
  const update = vi.fn();
  const root = mountField({ pick, needsName, update });

  const file = await chooseFile(root);

  expect(needsName).not.toHaveBeenCalled();
  expect(pick).toHaveBeenCalledWith(file, expect.any(Function), expect.any(Function));
  expect(update).toHaveBeenCalledWith("https://img.test/cover.png");
  expect(root.textContent).not.toContain(i18n.global.t("editor.image.waiting"));
});

it("keeps the name prompt, pending preview and disabled upload when ready is false", async () => {
  const pick = vi.fn();
  const needsName = vi.fn();
  const root = mountField({ pick, needsName }, false);

  await chooseFile(root);

  expect(pick).not.toHaveBeenCalled();
  expect(needsName).toHaveBeenCalledOnce();
  expect(root.textContent).toContain(i18n.global.t("editor.image.waiting"));
  const upload = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === i18n.global.t("editor.image.continueUpload"),
  );
  expect(upload?.disabled).toBe(true);
});
