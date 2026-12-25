import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const snapshot = new URL("../web/public/contracts/sandbox-contract.json", import.meta.url);
const docsDirectory = fileURLToPath(new URL("../docs/stage/", import.meta.url));
const editorLimits = new URL("../web/src/lib/opening-page-limits.json", import.meta.url);

// These fields describe implementation provenance. Other "source" fields,
// including sdk.context.source and openingPage.source, are author API details.
const privateFields = [
  ["generatedBy"],
  ["sources"],
  ["nativeBlocks", "source"],
  ["functionBar", "source"],
  ["cssDialect", "source"],
  ["sanitizer", "hostPath", "source"],
  ["scripts", "source"],
  ["provider", "source"],
  ["import", "source"],
];
const implementationReference = /(?:\bsrc\/|\bdocs\/|\binternal\/|\b__tests__\/|\bgitHub\.com\/hearthroom\/moonstage\b)/i;

export function projectPublicContract(contract, stageCommit) {
  if (contract.name !== "hearthroom-sandbox-contract" || !/^[a-f0-9]{40}$/.test(stageCommit)) {
    throw new Error("Expected a Hearthroom sandbox contract and an exact Stage SHA");
  }
  const publicContract = structuredClone(contract);
  for (const path of privateFields) {
    const owner = path.slice(0, -1).reduce((value, segment) => value?.[segment], publicContract);
    if (owner) delete owner[path.at(-1)];
  }
  if (implementationReference.test(JSON.stringify(publicContract))) {
    throw new Error("Public sandbox contract contains an implementation reference");
  }
  return { ...publicContract, stageCommit };
}

/**
 * The author docs published with this contract: one Markdown file per topic and language, plus index.json
 * with the topic order and the date each method and event became available. A date is stamped once, the first
 * time an item is published, and never changes afterwards.
 */
export function publicDocs({ topics, render, items, previous, stageCommit, today }) {
  const dated = items.filter((id) => /^(?:method|prop|event):/.test(id)).sort();
  const since = Object.fromEntries(dated.map((id) => [id, previous?.since?.[id] ?? today]));
  const locales = Object.keys(topics);
  const index = {
    stageCommit,
    topics: topics[locales[0]].map(({ id }) => {
      const same = (key) => Object.fromEntries(locales.map((l) => [l, topics[l].find((t) => t.id === id)[key]]));
      return { id, title: same("title"), summary: same("summary") };
    }),
    since,
  };
  return new Map([...render(since), ["index.json", JSON.stringify(index, null, 2) + "\n"]]);
}

async function main(args) {
  const [mode, stageDirectory = resolve(root, "stage")] = args;
  if (!["--check", "--write"].includes(mode) || args.length > 2) {
    throw new Error("Usage: public-sandbox-contract.mjs --check|--write [Stage checkout]");
  }
  const git = (cwd, ...command) => execFileSync("git", command, { cwd, encoding: "utf8" }).trim();
  const [fileMode, type, pin, path] = git(root, "ls-tree", "HEAD", "--", "stage").split(/\s+/);
  if (fileMode !== "160000" || type !== "commit" || path !== "stage") {
    throw new Error("Hearthroom does not pin a Stage gitlink");
  }
  if (git(stageDirectory, "rev-parse", "HEAD") !== pin) {
    throw new Error("Stage checkout does not match the Hearthroom gitlink");
  }

  const source = git(stageDirectory, "show", "HEAD:contract/sandbox-contract.json");
  if (git(stageDirectory, "status", "--porcelain")) throw new Error("Stage checkout has uncommitted changes");
  const { authorDocs } = JSON.parse(git(stageDirectory, "show", "HEAD:package.json"));
  const author = await import(pathToFileURL(join(stageDirectory, authorDocs)));
  const docs = { ...author.loadDocs(stageDirectory), contract: JSON.parse(source) };
  const contract = projectPublicContract(author.publicContract(docs.contract, docs.status), pin);
  const indexPath = join(docsDirectory, "index.json");
  const pages = publicDocs({
    topics: docs.topics,
    render: (since) => author.publicFiles(docs, since),
    items: author.publicItems(docs),
    previous: existsSync(indexPath) ? JSON.parse(readFileSync(indexPath, "utf8")) : null,
    stageCommit: pin,
    // A check never needs a new date: an item without one is an unpublished change.
    today: mode === "--write" ? new Date().toISOString().slice(0, 10) : "unpublished",
  });
  for (const [path, text] of pages) {
    if (implementationReference.test(text)) throw new Error(`Stage docs ${path} contain an implementation reference`);
  }
  const { openingPageMaxBytes, workshopOpeningPageMaxBytes } = contract.provider ?? {};
  // Public builds omit Stage, and Vite serves public/ assets without transforming imports.
  const files = [
    [fileURLToPath(snapshot), JSON.stringify(contract, null, 2) + "\n"],
    [fileURLToPath(editorLimits), JSON.stringify({ openingPageMaxBytes, workshopOpeningPageMaxBytes }, null, 2) + "\n"],
    ...[...pages].map(([path, text]) => [join(docsDirectory, path), text]),
  ];
  const stale = existsSync(docsDirectory)
    ? readdirSync(docsDirectory, { recursive: true }).filter((path) => /\.(?:md|json)$/.test(path) && !pages.has(path))
    : [];
  for (const path of stale) {
    if (mode === "--write") rmSync(join(docsDirectory, path));
    else throw new Error(`docs/stage/${path} is not in the pinned Stage; regenerate with --write`);
  }
  for (const [path, data] of files) {
    if (mode === "--write") {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, data);
    } else if (!existsSync(path) || readFileSync(path, "utf8") !== data) {
      throw new Error(`Contract snapshot ${path} differs from the pinned Stage; regenerate with --write`);
    }
  }
  console.log(`Public sandbox contract and author docs match pinned Stage ${pin}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
