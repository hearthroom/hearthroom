import { clientIp } from './client-ip';
import { bindMetricsDb, parseMetricsFlushMs, recordOpsMetric } from "./metrics-buffer";
import { readShortLinkConfig, SHORT_CODE, shortLinkDestination, type ShortLinkSettingsEnv } from "./short-links";

interface RedirectEnv extends ShortLinkSettingsEnv {
  DB: D1Database;
  SHORT_LOOKUP_LIMIT: RateLimit;
  METRICS_FLUSH_MS?: string;
}

type Outcome = "hit" | "not_found" | "limited" | "unavailable";
const responseHeaders = { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" };

export default {
  async fetch(request: Request, env: RedirectEnv, ctx: ExecutionContext): Promise<Response> {
    function finish(outcome: Outcome, target?: URL): Response {
      const db = bindMetricsDb(env.DB, env.DB, ctx, parseMetricsFlushMs(env.METRICS_FLUSH_MS));
      ctx.waitUntil(recordOpsMetric(db, "short_link", "resolve", outcome));
      if (target) {
        return new Response(null, {
          status: 302,
          headers: { ...responseHeaders, Location: target.href, "Referrer-Policy": "no-referrer" },
        });
      }
      return new Response(request.method === "HEAD" ? null : "Not Found", { status: 404, headers: responseHeaders });
    }

    const url = new URL(request.url);
    const code = url.pathname.slice(1);
    if (request.method !== "GET" || !SHORT_CODE.test(code)) return finish("not_found");
    try {
      // Limit plausible guesses before touching storage. Keep the same 404 when blocked.
      const allowed = await env.SHORT_LOOKUP_LIMIT.limit({ key: clientIp(request) || "unknown" });
      if (!allowed.success) return finish("limited");
      const { shareOrigins, siteOrigin } = await readShortLinkConfig(env);
      if (!shareOrigins.includes(url.origin)) return finish("not_found");
      if (!siteOrigin) return finish("unavailable");
      const target = await shortLinkDestination(env.DB, code, siteOrigin);
      return target ? finish("hit", target) : finish("not_found");
    } catch {
      return finish("unavailable");
    }
  },
};
