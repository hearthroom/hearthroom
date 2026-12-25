import { AsyncLocalStorage } from "node:async_hooks";
import { exports as workerExports } from "cloudflare:workers";
import { createExecutionContext, env } from "cloudflare:test";
import { afterAll, afterEach, aroundEach, beforeEach, TestRunner } from "vitest";
import worker from "../src/index";

interface TestScope {
  aborted: boolean;
  quiesced: boolean;
  inFlight: Set<Promise<unknown>>;
  deferredCleanups: (() => void)[];
  bodyScope?: TestScope;
  teardownScope?: TestScope;
}

class TestTimedOutAbortError extends Error {
  constructor() {
    super("Test timed out; background work aborted before teardown");
    this.name = "TestTimedOutAbortError";
  }
}

const QUIESCE_TIMEOUT_MS = 1500;
const origSetTimeout = globalThis.setTimeout.bind(globalThis);
const origClearTimeout = globalThis.clearTimeout.bind(globalThis);
const scopeStore = new AsyncLocalStorage<TestScope>();
let activeScope: TestScope | null = null;

function trackPromise<T>(scope: TestScope | null | undefined, promise: Promise<T>): Promise<T> {
  if (!scope) return promise;
  let done!: () => void;
  const settled = new Promise<void>((resolve) => { done = resolve; });
  scope.inFlight.add(settled);
  const finish = () => { scope.inFlight.delete(settled); done(); };
  return promise.then(
    (value) => { finish(); return value; },
    (error) => { finish(); throw error; },
  );
}

function wrapExecutionContext<T extends ExecutionContext>(ctx: T, scope: TestScope): T {
  return new Proxy(ctx, {
    get(target, prop, receiver) {
      if (prop === "waitUntil") {
        return (promise: Promise<unknown>) => {
          const safe = Promise.resolve(promise).catch((err) => {
            if (err instanceof TestTimedOutAbortError) return;
            throw err;
          });
          return target.waitUntil(trackPromise(scope, safe));
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function wrapPreparedStatement(stmt: D1PreparedStatement): D1PreparedStatement {
  const origBind = stmt.bind;
  const asyncMethods = new Map<PropertyKey, (...args: unknown[]) => Promise<unknown>>([
    ["first", stmt.first as (...args: unknown[]) => Promise<unknown>],
    ["run", stmt.run as (...args: unknown[]) => Promise<unknown>],
    ["all", stmt.all as (...args: unknown[]) => Promise<unknown>],
    ["raw", stmt.raw as (...args: unknown[]) => Promise<unknown>],
  ]);
  return new Proxy(stmt, {
    get(target, prop, receiver) {
      if (prop === "bind") {
        // Honour direct overrides on the statement instance (e.g. spying on stmt.bind)
        // without re-entering the override through target.bind.
        if (Object.prototype.hasOwnProperty.call(target, "bind")) {
          return Reflect.get(target, "bind", receiver);
        }
        return (...values: unknown[]) => wrapPreparedStatement(origBind.apply(target, values));
      }
      const origAsync = asyncMethods.get(prop);
      if (origAsync) {
        if (Object.prototype.hasOwnProperty.call(target, prop)) {
          return Reflect.get(target, prop, receiver);
        }
        return (...args: unknown[]) => {
          const scope = scopeStore.getStore();
          if (scope?.aborted) return Promise.reject(new TestTimedOutAbortError());
          return trackPromise(scope, origAsync.apply(target, args));
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function patchDatabaseMethods(db: D1Database | D1DatabaseSession): void {
  const target = db as unknown as Record<string, unknown>;
  if (target.__testIsolationPatched) return;
  const origPrepare = db.prepare.bind(db);
  const origBatch = db.batch.bind(db);
  const origExec = "exec" in db && typeof db.exec === "function" ? db.exec.bind(db) : null;
  const origWithSession = "withSession" in db && typeof db.withSession === "function" ? db.withSession.bind(db) : null;

  const defineMethod = (name: string, fn: unknown) => {
    try {
      Object.defineProperty(db, name, { value: fn, writable: true, configurable: true });
    } catch {
      // Ignore if binding object is non-configurable in a future runtime.
    }
  };

  defineMethod("prepare", (sql: string) => {
    const scope = scopeStore.getStore();
    if (scope?.aborted) throw new TestTimedOutAbortError();
    return wrapPreparedStatement(origPrepare(sql));
  });
  defineMethod("batch", <T = unknown>(statements: D1PreparedStatement[]) => {
    const scope = scopeStore.getStore();
    if (scope?.aborted) return Promise.reject(new TestTimedOutAbortError());
    return trackPromise(scope, origBatch<T>(statements));
  });
  if (origExec) {
    defineMethod("exec", (sql: string) => {
      const scope = scopeStore.getStore();
      if (scope?.aborted) return Promise.reject(new TestTimedOutAbortError());
      return trackPromise(scope, origExec(sql));
    });
  }
  if (origWithSession) {
    defineMethod("withSession", (constraintOrBookmark?: string) => {
      const scope = scopeStore.getStore();
      if (scope?.aborted) throw new TestTimedOutAbortError();
      const session = origWithSession(constraintOrBookmark);
      patchDatabaseMethods(session);
      return session;
    });
  }
  try {
    Object.defineProperty(db, "__testIsolationPatched", { value: true, enumerable: false });
  } catch {
    // Ignore if non-extensible.
  }
}

let installed = false;
function installTestIsolationGuards(): void {
  if (installed) return;
  installed = true;

  // 1. Guard globalThis.fetch so timed-out continuations cannot trigger real outbound
  //    requests even if the test's own afterEach restored fetch mocks synchronously.
  const origFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = function guardedFetch(input: RequestInfo | URL, init?: RequestInit) {
    const scope = scopeStore.getStore();
    if (scope?.aborted) return Promise.reject(new TestTimedOutAbortError());
    return trackPromise(scope, origFetch(input, init));
  };

  // 2. Guard SELF.fetch (cloudflare:test's SELF is a Proxy delegating every property
  //    lookup to `workerExports.default`). Intercepting on `workerExports.default` (or
  //    its prototype filtered to `this === workerExports.default`) catches calls on the
  //    caller side, where AsyncLocalStorage still identifies the timed-out test even
  //    after the next test has started, without touching env.TEST_OUTBOUND or env.ASSETS.
  const selfTarget = (workerExports as { default?: Fetcher }).default;
  if (selfTarget && typeof selfTarget.fetch === "function") {
    const origSelfFetch = selfTarget.fetch;
    const guarded = function guardedSelfFetch(this: unknown, ...args: Parameters<Fetcher["fetch"]>) {
      if (this === selfTarget) {
        const scope = scopeStore.getStore();
        if (scope?.aborted) return Promise.reject(new TestTimedOutAbortError());
        return trackPromise(scope, origSelfFetch.apply(this, args));
      }
      return origSelfFetch.apply(this, args);
    };
    for (const target of [selfTarget, Object.getPrototypeOf(selfTarget)]) {
      if (!target) continue;
      try {
        Object.defineProperty(target, "fetch", { value: guarded, writable: true, configurable: true });
        if (selfTarget.fetch === guarded) break;
      } catch {
        // Try next object in prototype chain.
      }
    }
  }

  // 2b. Guard ExecutionContext.prototype.waitUntil so waitUntil tasks registered via
  //     createExecutionContext() are tracked in scope.inFlight even before worker.fetch
  //     runs, and aborted tasks do not emit spurious unhandledRejection noise.
  const execProto = Object.getPrototypeOf(createExecutionContext()) as ExecutionContext | null;
  if (execProto && typeof execProto.waitUntil === "function") {
    const origWaitUntil = execProto.waitUntil;
    execProto.waitUntil = function guardedWaitUntil(this: ExecutionContext, promise: Promise<unknown>) {
      const scope = scopeStore.getStore() ?? activeScope;
      const safe = Promise.resolve(promise).catch((err) => {
        if (err instanceof TestTimedOutAbortError) return;
        throw err;
      });
      return origWaitUntil.call(this, trackPromise(scope, safe));
    };
  }

  // 3. Guard worker.fetch & worker.scheduled (re-binds AsyncLocalStorage across SELF.fetch
  //    RPC boundaries and tracks ctx.waitUntil promises in scope.inFlight).
  if (typeof worker.fetch === "function") {
    const origWorkerFetch = worker.fetch.bind(worker);
    worker.fetch = function guardedWorkerFetch(request, workerEnv, ctx) {
      const callerScope = scopeStore.getStore();
      const scope = callerScope ?? activeScope;
      if (scope?.aborted) return Promise.reject(new TestTimedOutAbortError());
      if (!scope) return origWorkerFetch(request, workerEnv, ctx);
      const wrappedCtx = ctx ? wrapExecutionContext(ctx, scope) : ctx;
      return trackPromise(scope, scopeStore.run(scope, () => Promise.resolve(origWorkerFetch(request, workerEnv, wrappedCtx))));
    };
  }
  if (typeof worker.scheduled === "function") {
    const origWorkerScheduled = worker.scheduled.bind(worker);
    worker.scheduled = function guardedWorkerScheduled(controller, workerEnv, ctx) {
      const callerScope = scopeStore.getStore();
      const scope = callerScope ?? activeScope;
      if (scope?.aborted) return Promise.reject(new TestTimedOutAbortError());
      if (!scope) return origWorkerScheduled(controller, workerEnv, ctx);
      const wrappedCtx = ctx ? wrapExecutionContext(ctx, scope) : ctx;
      return trackPromise(scope, scopeStore.run(scope, () => Promise.resolve(origWorkerScheduled(controller, workerEnv, wrappedCtx))));
    };
  }

  // 4. Guard env.DB so timed-out continuations cannot mutate D1 during the next test.
  if (env.DB) patchDatabaseMethods(env.DB);
}

installTestIsolationGuards();

function isScopeAborted(scope: TestScope): boolean {
  return scope.aborted || scope.bodyScope?.aborted === true;
}

/**
 * Defer synchronous mock/upstream restoration when the current test has timed out or
 * still has in-flight Worker/DB/fetch work. Normal tests run cleanup immediately.
 */
export function deferOrRunCleanup(fn: () => void): void {
  const scope = scopeStore.getStore() ?? activeScope;
  if (scope && (isScopeAborted(scope) || scope.inFlight.size > 0)) {
    scope.deferredCleanups.push(fn);
    return;
  }
  fn();
}

function flushDeferredCleanups(scope: TestScope): void {
  const cleanups = scope.deferredCleanups.splice(0);
  for (const fn of cleanups) fn();
}

async function quiesceScope(scope: TestScope): Promise<void> {
  if (scope.quiesced) return;
  scope.quiesced = true;
  const aborted = isScopeAborted(scope);
  if (scope.inFlight.size === 0 && !aborted) return;
  const deadline = Date.now() + QUIESCE_TIMEOUT_MS;
  while (scope.inFlight.size > 0) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    let timerId: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timerId = origSetTimeout(resolve, remaining);
    });
    await Promise.race([Promise.allSettled([...scope.inFlight]), timeout]);
    if (timerId !== undefined) origClearTimeout(timerId);
    // Let settled continuations run one microtask so any follow-up call hits the abort guard.
    await Promise.resolve();
  }
  // If timed out, give one macrotask turn so immediate post-timeout continuations unwind
  // before deferred cleanup restores real upstream implementations.
  if (aborted) {
    await new Promise<void>((resolve) => origSetTimeout(resolve, 0));
    if (scope.inFlight.size > 0) {
      const remaining = Math.max(0, deadline - Date.now());
      if (remaining > 0) {
        let timerId: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<void>((resolve) => {
          timerId = origSetTimeout(resolve, remaining);
        });
        await Promise.race([Promise.allSettled([...scope.inFlight]), timeout]);
        if (timerId !== undefined) origClearTimeout(timerId);
      }
    }
  }
}

// The app can recover from a provider failure. Check at teardown, outside its catch blocks.
async function assertNoExternalRequests() {
  const response = await env.TEST_OUTBOUND.fetch("https://test.invalid/drain");
  const requests = await response.text();
  if (requests) throw new Error(`Unmocked outbound requests:\n${requests}`);
}

const wrappedAfterEachHooks = new WeakSet<Function>();

function wrapSuiteAfterEachHooks(suite: unknown): void {
  let current = suite as { suite?: unknown; file?: unknown } | null | undefined;
  while (current) {
    const hooks = TestRunner.getSuiteHooks(current as Parameters<typeof TestRunner.getSuiteHooks>[0]);
    if (hooks?.afterEach) {
      for (let i = 0; i < hooks.afterEach.length; i++) {
        const orig = hooks.afterEach[i];
        if (!orig || wrappedAfterEachHooks.has(orig)) continue;
        // Run each afterEach hook inside the test's non-aborted teardownScope so a
        // timed-out test's own cleanup (e.g. D1 DELETE / DROP TRIGGER) succeeds while
        // zombie continuations from the timed-out test body stay in aborted bodyScope.
        const wrapped = Object.assign(function teardownScopeHook(this: unknown, ...args: unknown[]) {
          const scope = scopeStore.getStore() ?? activeScope;
          const teardown = scope?.teardownScope;
          if (!teardown) return (orig as (...a: unknown[]) => unknown).apply(this, args);
          const prevActive = activeScope;
          activeScope = teardown;
          try {
            const result = scopeStore.run(teardown, () => (orig as (...a: unknown[]) => unknown).apply(this, args));
            if (result && typeof (result as PromiseLike<unknown>).then === "function") {
              return Promise.resolve(result).finally(() => {
                if (activeScope === teardown) activeScope = prevActive;
              });
            }
            if (activeScope === teardown) activeScope = prevActive;
            return result;
          } catch (err) {
            if (activeScope === teardown) activeScope = prevActive;
            throw err;
          }
        }, orig);
        wrappedAfterEachHooks.add(wrapped);
        hooks.afterEach[i] = wrapped as typeof orig;
      }
    }
    const next = "filepath" in current ? null : (current.suite ?? current.file);
    current = next === current ? null : (next as typeof current);
  }
}

aroundEach(async (runTest) => {
  const bodyScope: TestScope = { aborted: false, quiesced: false, inFlight: new Set(), deferredCleanups: [] };
  const teardownScope: TestScope = {
    aborted: false,
    quiesced: false,
    inFlight: bodyScope.inFlight,
    deferredCleanups: bodyScope.deferredCleanups,
    bodyScope,
  };
  bodyScope.teardownScope = teardownScope;
  activeScope = bodyScope;
  try {
    await scopeStore.run(bodyScope, () => runTest());
  } finally {
    await quiesceScope(bodyScope);
    flushDeferredCleanups(bodyScope);
    if (activeScope === bodyScope || activeScope === teardownScope) activeScope = null;
  }
});

beforeEach((ctx) => {
  const bodyScope = scopeStore.getStore() ?? activeScope;
  if (!bodyScope) return;
  wrapSuiteAfterEachHooks(ctx.task.suite ?? ctx.task.file);
  ctx.signal.addEventListener("abort", () => {
    bodyScope.aborted = true;
  }, { once: true });
});

afterEach(async () => {
  const scope = scopeStore.getStore() ?? activeScope;
  const target = scope?.bodyScope ?? scope;
  if (target) {
    await quiesceScope(target);
    flushDeferredCleanups(target);
  }
  await assertNoExternalRequests();
});

afterAll(assertNoExternalRequests);
