import assert from "node:assert/strict";
import { test } from "node:test";
import { createRefreshCoordinator, classifyRefresh, refreshAcrossTabs } from "../src/lib/api/refresh-coordinator.ts";

test("simultaneous SSR requests never share a refresh result, even with matching cookie strings", async () => {
  const coordinator = createRefreshCoordinator();
  const a = {}, b = {};
  let calls = 0;
  const start = async () => ({ identity: ++calls });
  const first = coordinator.run(true, a, "cookie-a", start);
  const same = coordinator.run(true, a, "cookie-a", start);
  const second = coordinator.run(true, b, "cookie-a", start);
  const changed = coordinator.run(true, a, "cookie-b", start);
  assert.equal(first, same);
  assert.notEqual(first, second);
  assert.notEqual(first, changed);
  assert.deepEqual(await Promise.all([first, same, second, changed]), [{identity:1},{identity:1},{identity:2},{identity:3}]);
});

test("SSR calls without request context never share state", async () => {
  const coordinator = createRefreshCoordinator();
  let calls = 0;
  const start = async () => ++calls;
  assert.deepEqual(await Promise.all([coordinator.run(true, undefined, "", start), coordinator.run(true, undefined, "", start)]), [1,2]);
});

test("browser calls coalesce and release state on success or rejection", async () => {
  const coordinator = createRefreshCoordinator();
  let calls = 0;
  const start = async () => ++calls;
  assert.deepEqual(await Promise.all([coordinator.run(false, undefined, "", start), coordinator.run(false, undefined, "", start)]), [1,1]);
  await assert.rejects(coordinator.run(false, undefined, "", async () => { throw new Error("offline"); }));
  assert.equal(await coordinator.run(false, undefined, "", start), 2);
});

test("only explicit 401 is classified as rejected credentials", () => {
  assert.equal(classifyRefresh(200), "retry");
  assert.equal(classifyRefresh(401), "unauthorized");
  for (const status of [0,403,429,500,503]) assert.equal(classifyRefresh(status), "unavailable");
});

test("two browser tabs recheck under a shared lock and rotate only once", async () => {
  let tail = Promise.resolve();
  let active = false;
  let rotations = 0;
  const lock = (operation) => {
    const pending = tail.then(operation);
    tail = pending.then(() => {}, () => {});
    return pending;
  };
  const check = async () => ({ status: active ? 200 : 401 });
  const refresh = async () => { rotations++; active = true; return { status: 200 }; };
  const results = await Promise.all([
    refreshAcrossTabs(lock, check, refresh, (value) => value.status),
    refreshAcrossTabs(lock, check, refresh, (value) => value.status),
  ]);
  assert.deepEqual(results, [{status:200}, {status:200}]);
  assert.equal(rotations, 1);
});

test("cross-tab recheck does not rotate during an outage", async () => {
  const result = await refreshAcrossTabs(
    (operation) => operation(),
    async () => ({ status: 503 }),
    async () => { throw new Error("unexpected rotation"); },
    (value) => value.status,
  );
  assert.equal(result.status, 503);
});

test("unsupported browser locks fall back to a single refresh", async () => {
  const result = await refreshAcrossTabs(undefined, async () => { throw new Error("unexpected check"); }, async () => ({status:200}), (value) => value.status);
  assert.equal(result.status, 200);
});
