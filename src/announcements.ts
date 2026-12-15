import { Hono } from "hono";
import { announcementLocales, unreadWindow, type AnnouncementCopy, type Category } from "../shared/announcements";
import { requireMember } from "./members";
import { bumpOp } from "./ops-metrics";
import type { Env } from "./types";

function publicCopy({ title, summary, cover, body }: AnnouncementCopy) {
  return { title, summary, cover, body };
}

export const announcementRoutes = new Hono<{ Bindings: Env }>();
// ?1 and ?2 are always the authenticated member (null for guests) and server time.
// The same predicate guards both delivery and every read mutation.
const visible = `a.starts_at<=?2 AND (a.ends_at IS NULL OR a.ends_at>?2) AND (
  a.audience='everyone' OR (?1 IS NOT NULL AND (a.audience='members' OR
    (a.audience='list' AND EXISTS (SELECT 1 FROM announcement_targets t
       WHERE t.announcement_id=a.id AND t.member_id=?1)))))`;

for (const path of ["/v1/announcements", "/v1/me/announcements/read"]) {
  announcementRoutes.use(path, async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    await next();
    const operation = c.req.method === "POST" ? "read" : c.req.query("summary") === "1" ? "summary" : "list";
    c.executionCtx.waitUntil(
      bumpOp(
        c.env.DB,
        "announcement",
        operation,
        c.res.status < 400 ? "success" : c.res.status < 500 ? "denied" : "error",
      ),
    );
  });
}
announcementRoutes.get("/v1/announcements", async (c) => {
  const member = c.req.header("Authorization") ? (await requireMember(c)).id : null;
  const now = Date.now();
  const lang = announcementLocales.find((l) => l === c.req.query("lang")) ?? "zh-Hant";
  const summary = c.req.query("summary") === "1";
  const rows = await c.env.DB.prepare(
    `SELECT a.id,a.category,a.starts_at,a.ends_at,
      a.popup AND (a.popup_until IS NULL OR a.popup_until>?2) AS popup,
      a.starts_at>?3 AND r.read_at IS NULL AS unread,
      ${summary ? "NULL" : "json_extract(a.content,?4)"} AS copy
    FROM announcements a LEFT JOIN announcement_reads r ON r.member_id=?1 AND r.announcement_id=a.id
    WHERE ${visible} ${summary ? "AND a.starts_at>?3" : ""}
    ORDER BY a.starts_at DESC,a.id DESC`,
  )
    .bind(member, now, now - unreadWindow, ...(summary ? [] : ["$." + lang]))
    .all<{
      id: string;
      category: Category;
      starts_at: number;
      ends_at: number | null;
      popup: number;
      unread: number;
      copy: string | null;
    }>();
  return c.json({
    items: rows.results.map((row) => ({
      ...(row.copy ? publicCopy(JSON.parse(row.copy)) : {}),
      id: row.id,
      category: row.category,
      startsAt: row.starts_at,
      endsAt: row.ends_at,
      popup: !!row.popup,
      unread: !!row.unread,
    })),
  });
});

announcementRoutes.post("/v1/me/announcements/read", async (c) => {
  const member = await requireMember(c);
  const body = await c.req.json().catch(() => null);
  const single = typeof body?.id === "string" && body.id.length > 0;
  const category = body?.category === "news" || body?.category === "models";
  if (single === category) return c.json({ error: "invalid_selection" }, 400);
  const now = Date.now();
  const result = await c.env.DB.prepare(
    `INSERT INTO announcement_reads(member_id,announcement_id,read_at)
    SELECT ?1,a.id,?2 FROM announcements a WHERE ${visible} AND
      ${single ? "a.id=?3" : "a.category=?3 AND a.starts_at>?4"}
    ON CONFLICT(member_id,announcement_id) DO NOTHING`,
  )
    .bind(member.id, now, single ? body.id : body.category, ...(single ? [] : [now - unreadWindow]))
    .run();
  if (
    single &&
    !result.meta.changes &&
    !(await c.env.DB.prepare(`SELECT 1 FROM announcements a WHERE ${visible} AND a.id=?3`)
      .bind(member.id, now, body.id)
      .first())
  )
    return c.json({ error: "unavailable" }, 404);
  return c.json({ ok: true });
});
