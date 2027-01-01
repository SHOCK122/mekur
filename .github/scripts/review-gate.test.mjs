import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequest, evaluate, run } from "./review-gate.mjs";

const REPO = "owner/repo";
const builder = { author: "owner", branch: "agent/builder/1-x", fromFork: false };
const dependabot = { author: "dependabot[bot]", branch: "dependabot/npm/x", fromFork: false };
const other = { author: "owner", branch: "fix/x", fromFork: false };

for (const [name, pr] of Object.entries({ builder, dependabot })) {
  test(`${name} PRs need both reviews`, () => {
    assert.equal(evaluate({ ...pr, labels: ["guardian-ok", "security-ok"] }).state, "success");
    assert.deepEqual(evaluate({ ...pr, labels: ["guardian-ok"] }), {
      state: "failure",
      description: "Missing security-ok",
    });
    assert.deepEqual(evaluate({ ...pr, labels: ["outside-review-ok"] }), {
      state: "failure",
      description: "Missing guardian-ok, security-ok",
    });
  });

  test(`${name} PRs labelled needs-human also need ready-for-owner`, () => {
    const labels = ["guardian-ok", "security-ok", "needs-human"];
    assert.deepEqual(evaluate({ ...pr, labels }), {
      state: "failure",
      description: "Missing ready-for-owner",
    });
    assert.equal(evaluate({ ...pr, labels: [...labels, "ready-for-owner"] }).state, "success");
  });
}

test("other PRs need only outside-review-ok, protected or not", () => {
  assert.equal(evaluate({ ...other, labels: ["outside-review-ok"] }).state, "success");
  assert.equal(evaluate({ ...other, labels: ["outside-review-ok", "needs-human"] }).state, "success");
  assert.deepEqual(evaluate({ ...other, labels: ["guardian-ok", "security-ok"] }), {
    state: "failure",
    description: "Missing outside-review-ok",
  });
});

test("a fork's branch name doesn't make it a builder PR", () => {
  const labels = ["guardian-ok", "security-ok"];
  assert.equal(evaluate({ ...builder, fromFork: true, labels }).state, "failure");
});

test("changes-requested fails any PR", () => {
  for (const pr of [builder, dependabot, other]) {
    const labels = ["guardian-ok", "security-ok", "outside-review-ok", "changes-requested"];
    assert.deepEqual(evaluate({ ...pr, labels }), {
      state: "failure",
      description: "Has changes-requested",
    });
  }
});

test("the longest message fits GitHub's 140 characters", () => {
  const { description } = evaluate({ ...builder, labels: ["needs-human", "changes-requested"] });
  assert.ok(description.length <= 140, description);
});

/** A stand-in for the GitHub API holding one PR's labels. */
function fakeGitHub({ labels, staleReads = false, failOn }) {
  const current = new Set(labels);
  const statuses = [];
  const request = async (method, path, body) => {
    if (method === failOn) throw new Error("API down");
    if (method === "POST") {
      assert.equal(path, `/repos/${REPO}/statuses/new-sha`);
      statuses.push(body);
    } else if (method === "DELETE") {
      assert.equal(path, `/repos/${REPO}/issues/7/labels/outside-review-ok`);
      current.delete("outside-review-ok");
    } else {
      return {
        labels: [...(staleReads ? labels : current)].map((name) => ({ name })),
        user: { login: "owner" },
        head: { ref: "fix/x", repo: { full_name: REPO } },
      };
    }
  };
  const fire = (action, eventLabels = []) =>
    run({
      event: {
        action,
        pull_request: { number: 7, head: { sha: "new-sha" }, labels: eventLabels },
      },
      repo: REPO,
      runUrl: "https://example.test/run",
      request,
    });
  return { current, statuses, fire };
}

for (const action of ["synchronize", "reopened"]) {
  test(`${action} removes outside-review-ok and fails`, async () => {
    for (const staleReads of [false, true]) {
      const github = fakeGitHub({ labels: ["outside-review-ok"], staleReads });
      await github.fire(action);
      assert.equal(github.current.has("outside-review-ok"), false);
      assert.equal(github.statuses.at(-1).state, "failure");
      assert.equal(github.statuses.at(-1).context, "Reviewed");
    }
  });
}

test("a label event around a new commit can't leave it passing, in either order", async () => {
  for (const order of [["labeled", "synchronize"], ["synchronize", "labeled"]]) {
    const github = fakeGitHub({ labels: ["outside-review-ok"] });
    for (const action of order) await github.fire(action);
    assert.equal(github.statuses.at(-1).state, "failure");
  }
});

test("uses the PR's current labels, not the event's copy", async () => {
  const github = fakeGitHub({ labels: [] });
  await github.fire("labeled", [{ name: "outside-review-ok" }]);
  assert.equal(github.statuses.at(-1).state, "failure");
});

test("a label change keeps outside-review-ok and passes", async () => {
  const github = fakeGitHub({ labels: ["outside-review-ok"] });
  await github.fire("labeled");
  assert.equal(github.current.has("outside-review-ok"), true);
  assert.equal(github.statuses.at(-1).state, "success");
});

test("an API failure leaves the status pending, not an older success", async () => {
  const github = fakeGitHub({ labels: ["outside-review-ok"], failOn: "GET" });
  await assert.rejects(github.fire("labeled"), /API down/);
  assert.equal(github.statuses.at(-1).state, "pending");
});

test("only a missing label may return 404", async () => {
  const request = createRequest({
    apiUrl: "https://api.test",
    token: "t",
    fetchImpl: async () => new Response("{}", { status: 404 }),
  });
  assert.equal(await request("DELETE", "/x", undefined, { allow404: true }), undefined);
  await assert.rejects(request("GET", "/x"), /GET \/x returned 404/);
});
