export const CHAT_BODY_MISSING = "chat_body_missing";

const FAMILIES = [
  "gemini", "claude", "deepseek", "gpt", "grok", "qwen", "minimax", "kimi", "glm", "mimo", "ling", "gemma", "seed", "other", "unknown",
] as const;
const MODES = ["classic", "immersive", "sandbox"] as const;

export function chatBodyObservation(raw: unknown) {
  if (!raw || typeof raw !== "object") return null;
  const { modelFamily, hasDisplayRules, hasCardCss, pageMode, hasThinking } = raw as Record<string, unknown>;
  const family = FAMILIES.find(value => value === modelFamily);
  const mode = MODES.find(value => value === pageMode);
  if (!family || !mode || typeof hasDisplayRules !== "boolean" || typeof hasCardCss !== "boolean" || typeof hasThinking !== "boolean") return null;
  return { modelFamily: family, hasDisplayRules, hasCardCss, pageMode: mode, hasThinking };
}
