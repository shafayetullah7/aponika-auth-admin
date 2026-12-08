import assert from "node:assert/strict";
import { test } from "node:test";
import { createRefreshCoordinator, classifyRefresh } from "../src/lib/api/refresh-coordinator.ts";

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
