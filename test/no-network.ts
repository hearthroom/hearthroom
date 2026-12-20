import { env } from "cloudflare:test";
import { afterAll, afterEach } from "vitest";

// The app can recover from a provider failure. Check at teardown, outside its catch blocks.
async function assertNoExternalRequests() {
  const response = await env.TEST_OUTBOUND.fetch("https://test.invalid/drain");
  const requests = await response.text();
  if (requests) throw new Error(`Unmocked outbound requests:\n${requests}`);
}

afterEach(assertNoExternalRequests);
afterAll(assertNoExternalRequests);
