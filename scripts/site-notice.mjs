#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSiteNotice, SITE_NOTICE_KEY } from "../shared/site-notice.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const quote = value => "'" + value.replaceAll("'", "''") + "'";
const status = `SELECT key,value,updated_at FROM community_settings WHERE key=${quote(SITE_NOTICE_KEY)};`;

function timestamp(value, label) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
      || !Number.isFinite(Date.parse(value))) {
    throw new Error(`${label} must use ISO date and time with an explicit timezone`);
  }
  const date = value.slice(0, 10);
  if (new Date(date + "T00:00:00Z").toISOString().slice(0, 10) !== date) {
    throw new Error(`${label} must name a valid calendar date`);
  }
  return Date.parse(value);
}

export function siteNoticeCommand(args, now = Date.now(), readFile = path => readFileSync(path, "utf8")) {
  const [action, ...options] = args;
  if (!["set", "status", "clear"].includes(action)) throw new Error("Use set, status, or clear");
  let target;
  let file;
  for (let index = 0; index < options.length; index++) {
    const option = options[index];
    if (option === "--local" || option === "--remote") {
      if (target) throw new Error("Choose one of --local or --remote");
      target = option;
    } else if (option === "--file" && action === "set" && !file && options[index + 1] && !options[index + 1].startsWith("--")) {
      file = options[++index];
    } else {
      throw new Error("Unknown or incomplete option: " + option);
    }
  }
  if (!target) throw new Error("Choose --local or --remote explicitly");
  if (action === "status") return { target, sql: status };
  if (action === "clear") {
    return { target, sql: `DELETE FROM community_settings WHERE key=${quote(SITE_NOTICE_KEY)};\n${status}` };
  }
  if (!file) throw new Error("set requires --file <notice.json>");
  const input = JSON.parse(readFile(file));
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Expected a notice object");
  const notice = parseSiteNotice({
    ...input,
    startsAt: timestamp(input.startsAt, "startsAt"),
    endsAt: timestamp(input.endsAt, "endsAt"),
  });
  if (input.link != null && !notice.link) throw new Error("Notice link must be HTTPS or an absolute site path");
  if (notice.endsAt <= now) throw new Error("Notice window must end in the future");
  const sql = `INSERT INTO community_settings(key,value,updated_by,updated_at)
    VALUES(${quote(SITE_NOTICE_KEY)},${quote(JSON.stringify(notice))},'site-notice-operator',${now})
    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_by=excluded.updated_by,updated_at=excluded.updated_at;\n${status}`;
  return { target, sql };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { target, sql } = siteNoticeCommand(process.argv.slice(2));
    const result = spawnSync(process.execPath, [join(root, "node_modules/wrangler/bin/wrangler.js"),
      "d1", "execute", "DB", target, "--command", sql, "--json"], { cwd: root, stdio: "inherit" });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
