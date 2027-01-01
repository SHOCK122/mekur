import { describe, expect, it } from "vitest";

// Node has a localStorage of its own from version 25, which does nothing
// useful without a file to store in. Where it hid jsdom's, tests failed
// depending on the Node version (#75). vitest now puts jsdom's in place.
describe.each(["localStorage", "sessionStorage"] as const)("%s in tests", (name) => {
  it("is jsdom's, not Node's", () => {
    const { jsdom } = globalThis as unknown as { jsdom: { window: Window } };
    expect(globalThis[name]).toBe(jsdom.window[name]);
    expect(globalThis[name]).toBeInstanceOf(Storage);
  });

  it("stores text, and lists its keys as browsers do", () => {
    const storage = globalThis[name];
    storage.setItem("a", 1 as unknown as string);
    expect(storage.getItem("a")).toBe("1");
    expect(storage.getItem("b")).toBeNull();
    expect(Object.keys(storage)).toEqual(["a"]);
  });

  // Relies on the test above having stored something.
  it("starts each test empty", () => {
    expect(globalThis[name]).toHaveLength(0);
  });
});
