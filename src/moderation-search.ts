import { tagNamesFor } from "../shared/tag-catalog";
import { boundedSearchPattern } from "./search-text";
import { HttpError } from "./types";

// Keep the indexed number lookup separate from partial name searches. Never
// search the report name unless the caller can see that name in the queue.
export function staffSearch(scope: "card" | "case" | "report", raw = "", tags = "", nameGate = "") {
  const q = raw.trim().slice(0, 100);
  const args: string[] = [];
  const terms: string[] = [];
  if (/^#?[1-9]\d{0,11}$/.test(q)) {
    terms.push(({card:"c.id", case:"k.card_number", report:"g.card_id"})[scope] + "=?");
    args.push(q.replace(/^#/, ""));
  } else if (q) {
    const pattern = boundedSearchPattern("%" + q.replace(/[\\%_]/g, "\\$&") + "%");
    if (pattern === null) return { sql: " AND 0", args };
    if (nameGate) terms.push(nameGate);
    terms.push(({card:"c.names", case:"k.title", report:"g.names"})[scope] + " LIKE ? ESCAPE '\\'");
    args.push(pattern);
  }
  const source = scope === "case" ? "k.public_evidence,'$.tags'" : "c.tags";
  for (const key of new Set(tags.split(",").filter(Boolean))) {
    const names = tagNamesFor(key);
    if (!names) throw new HttpError(400, "invalid_arguments");
    terms.push(`EXISTS(SELECT 1 FROM json_each(${source}) t WHERE t.value IN (SELECT value FROM json_each(?)))`);
    args.push(JSON.stringify(names));
  }
  return { sql: terms.map(term => " AND " + term).join(""), args };
}
