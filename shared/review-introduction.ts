import MarkdownIt from "markdown-it";

export const translations = { En: "en", Ja: "ja", Ko: "ko" } as const;
export type Suffix = keyof typeof translations;
export const suffixes = Object.keys(translations) as Suffix[];
export const translatedFields = ["roleName", "roleDesc", "roleWelcome", "roleReadme"] as const;
export const introductionKeys = ["roleReadme", ...suffixes.flatMap(s => translatedFields.map(key => `${key}${s}` as const))] as const;
export type Introduction = Partial<Record<typeof introductionKeys[number], string>>;

// Use the card renderer's grammar. Only direct inline children render as media:
// an image's children are alt text, and fenced examples are literal text.
export const cardMarkdownOptions = { html: false, linkify: true, breaks: true };
export const cardImageSource = (src: string) => /^https:\/\//i.test(src);
const parser = new MarkdownIt(cardMarkdownOptions);

export function readmeMedia(source: string) {
  const images: string[] = [];
  const links = new Set<string>();
  for (const block of parser.parse(source, {})) {
    for (const token of block.children ?? []) {
      if (token.type === "image") {
        const src = token.attrGet("src") ?? "";
        if (cardImageSource(src)) images.push(src);
      } else if (token.type === "link_open") {
        const href = token.attrGet("href") ?? "";
        if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) links.add(href);
      }
    }
  }
  return { images, externalLinks: [...links] };
}

// Allowlist visitor text only, even when the source contains private translations.
export function introductionFields(doc: Record<string, unknown>) {
  const fields: Introduction = {};
  const media: Record<string, { imageCount: number; externalLinks: string[] }> = {};
  for (const key of introductionKeys) {
    const value = doc[key];
    if (typeof value !== "string" || !value.trim()) continue;
    fields[key] = value;
    if (key.startsWith("roleReadme")) {
      const { images, externalLinks } = readmeMedia(value);
      media[key] = { imageCount: images.length, externalLinks };
    }
  }
  return { ...fields, ...(Object.keys(media).length ? { readmeMedia: media } : {}) };
}
