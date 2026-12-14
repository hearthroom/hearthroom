// Narrow the sealed review projection to text displayed in a suspension case.
// Never forward revision metadata, private resource identifiers or image URLs.
const text = (v: unknown) => typeof v === "string" ? v : "";
const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
const rows = (v: unknown) => Array.isArray(v) ? v.map(record) : [];
const strings = (v: unknown) => Array.isArray(v) ? v.map(text) : [];

function worldSettings(value: unknown) {
  if (!value) return;
  const world = record(JSON.parse(text(value)));
  return {
    maxSpeakers: Number(world.maxSpeakers), strictness: text(world.strictness),
    characters: rows(world.characters).map(c => ({
      name: text(c.name), sex: text(c.sex), profile: text(c.profile), description: text(c.description),
    })),
  };
}

export function moderationSettings(settings: Record<string, unknown>) {
  const doc = record(settings.document);
  const greetings = record(settings.greetings);
  const asset = record(settings.authorAsset);
  return {
    document: {
      roleName: text(doc.roleName), userName: text(doc.userName), roleDesc: text(doc.roleDesc),
      roleDetailDesc: text(doc.roleDetailDesc), roleSpeech: text(doc.roleSpeech), language: text(doc.language),
      roleType: text(doc.roleType), roleSex: text(doc.roleSex), customInstructions: text(doc.customInstructions),
      talkExample: text(doc.talkExample), roleOutputContract: text(doc.roleOutputContract),
    },
    world: worldSettings(doc.world),
    greetings: { welcome: text(greetings.welcome), alternates: strings(greetings.alternates), prologue: strings(greetings.prologue) },
    worldbooks: rows(settings.worldbooks).map(book => ({
      name: text(book.name), description: text(book.description),
      entries: rows(book.entries).map(entry => ({
        name: text(entry.name), content: text(entry.content), keywords: strings(entry.keywords),
        secondaryKeywords: strings(entry.secondaryKeywords), category: text(entry.category),
        isEnabled: entry.isEnabled !== false, isConstant: entry.isConstant === true, triggerRegion: text(entry.triggerRegion),
      })),
    })),
    rules: rows(settings.reviewDisplayRules ?? asset.rules).map(rule => ({
      name: text(rule.name), find: text(rule.find), replace: text(rule.replace), enabled: rule.enabled !== false,
      targets: strings(rule.targets), promptOnly: rule.promptOnly === true, trimStrings: strings(rule.trimStrings),
    })),
    openingPage: text(asset.openingPage), openingPageTruncated: asset.openingPageTruncated === true,
    openingMode: text(asset.openingMode), pageMode: text(asset.pageMode), cardCss: text(asset.cardCss),
    mountTrigger: text(asset.mountTrigger), mountLayer: text(asset.mountLayer),
  };
}

export type ModerationSettings = ReturnType<typeof moderationSettings> & { version: string };
