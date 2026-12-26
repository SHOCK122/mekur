import { describe, expect, it } from "vitest";
import { createLimiter } from "../src/lib/limiter.js";

/** Tasks that record when they start and settle when told to. */
function tasks() {
  const started: string[] = [];
  const settle = new Map<string, { ok: () => void; fail: () => void }>();
  const task = (name: string) => () => {
    started.push(name);
    return new Promise<void>((resolve, reject) =>
      settle.set(name, { ok: resolve, fail: () => reject(new Error(name)) })
    );
  };
  return { started, settle, task };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("createLimiter", () => {
  it("runs up to the limit, then starts the rest in order as places free", async () => {
    const { started, settle, task } = tasks();
    const limiter = createLimiter(2, 10);
    const runs = ["a", "b", "c", "d"].map((name) => limiter.run(task(name)));
    expect(started).toEqual(["a", "b"]);
    settle.get("b")!.ok();
    await tick();
    expect(started).toEqual(["a", "b", "c"]);
    for (const name of ["a", "c", "d"]) {
      settle.get(name)!.ok();
      await tick();
    }
    expect(await Promise.all(runs)).toEqual([true, true, true, true]);
  });

  it("frees the place of a task that fails", async () => {
    const { started, settle, task } = tasks();
    const limiter = createLimiter(1, 10);
    const first = limiter.run(task("a"));
    void limiter.run(task("b"));
    settle.get("a")!.fail();
    expect(await first).toBe(true);
    await tick();
    expect(started).toEqual(["a", "b"]);
  });

  it("refuses a task when the line is full, and takes one again once it isn't", async () => {
    const { started, settle, task } = tasks();
    const limiter = createLimiter(1, 1);
    void limiter.run(task("a"));
    void limiter.run(task("b"));
    expect(await limiter.run(task("refused"))).toBe(false);
    settle.get("a")!.ok();
    await tick();
    void limiter.run(task("c"));
    settle.get("b")!.ok();
    await tick();
    expect(started).toEqual(["a", "b", "c"]);
  });
});
