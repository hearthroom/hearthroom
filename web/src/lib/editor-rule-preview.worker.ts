import { applyTavernRules } from "stage-canvas/rule-engine-core";
import { applyRules, REGEX_PREVIEW_MAX_CHARS } from "./regex-rules";
import type { PreviewMessage, PreviewWork } from "./editor-rule-preview";

const report = (message: PreviewMessage) => self.postMessage(message);

function done(html: string, hits: number, original: string) {
  // Large results can block the editor when cloned or mounted even if regex execution was fast.
  if (html.length > REGEX_PREVIEW_MAX_CHARS) {
    report({ kind: "done", html: original, hits, incomplete: true });
    return;
  }
  report({ kind: "done", html, hits });
}

self.addEventListener("message", ({ data: work }: MessageEvent<PreviewWork>) => {
  const { text, skip } = work;
  const skipped = new Set(skip);
  const rules = work.rules.map((rule, index) => skipped.has(index) ? { ...rule, enabled: false } : rule);
  const begin = (index: number) => report({ kind: "rule", index });
  if (work.kind === "test") {
    done(applyRules(text, rules, "ai", begin), 0, text);
    return;
  }
  const options = { macros: { char: work.char }, messageRole: "ai" as const };
  let hits = 0;
  if (text.trim()) {
    for (const [index, rule] of rules.entries()) {
      if (!rule.enabled) continue;
      begin(index);
      try {
        if (applyTavernRules(text, [rule], options).html !== text) hits++;
      } catch { /* Keep counting the other rules when a rule is invalid. */ }
    }
  }
  // Run the whole sequence so later rules see earlier replacements. The Stage
  // checkpoint also covers rules that become slow only on intermediate text.
  report({ kind: "compose" });
  const execution = {
    skipped: () => false,
    begin: ({ key }: { key: string }) => begin(Number(key.slice("card:".length))),
  };
  done(work.render ? applyTavernRules(text, rules, { ...options, execution }).html : text, hits, text);
});
report({ kind: "ready" });
