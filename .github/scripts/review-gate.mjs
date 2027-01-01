// Checks a PR's labels against "Who merges" in docs/AGENTS.md and reports the
// result as a commit status. Run by .github/workflows/review-gate.yml.
//
// It reports a commit status, not the job's own result, because the newest
// status always wins. Label and commit events can arrive close together, and
// runs may start out of order.
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

export const STATUS_NAME = "Reviewed";
export const OUTSIDE_REVIEW = "outside-review-ok";

/** Which labels a PR still needs, or must lose, before it may be merged. */
export function evaluate({ labels, author, branch, fromFork }) {
  const has = (label) => labels.includes(label);
  const nightly =
    author === "dependabot[bot]" ||
    (!fromFork && branch.startsWith("agent/builder/"));

  const required = nightly
    ? ["guardian-ok", "security-ok", ...(has("needs-human") ? ["ready-for-owner"] : [])]
    : [OUTSIDE_REVIEW];
  const missing = required.filter((label) => !has(label));

  const problems = [];
  if (has("changes-requested")) problems.push("Has changes-requested");
  if (missing.length > 0) problems.push(`Missing ${missing.join(", ")}`);

  return problems.length > 0
    ? { state: "failure", description: problems.join(". ") }
    : { state: "success", description: `Has ${required.join(", ")}` };
}

/** Handles one pull_request_target event. `request` calls the GitHub API. */
export async function run({ event, repo, runUrl, request }) {
  const { number, head } = event.pull_request;
  const report = (state, description) =>
    request("POST", `/repos/${repo}/statuses/${head.sha}`, {
      state,
      description,
      context: STATUS_NAME,
      target_url: runUrl,
    });

  // If anything below fails, this stays and blocks, not an older success.
  await report("pending", "Checking the review labels");

  // A closed PR can get new commits without an event, so reopening counts too.
  const mayHaveNewCommits = ["synchronize", "reopened"].includes(event.action);
  if (mayHaveNewCommits) {
    await request(
      "DELETE",
      `/repos/${repo}/issues/${number}/labels/${OUTSIDE_REVIEW}`,
      undefined,
      { allow404: true }, // it wasn't there
    );
  }

  // Read the labels now: the event's copy may be out of date by this point.
  const pr = await request("GET", `/repos/${repo}/pulls/${number}`);
  const labels = pr.labels
    .map((label) => label.name)
    .filter((name) => !(mayHaveNewCommits && name === OUTSIDE_REVIEW));

  const result = evaluate({
    labels,
    author: pr.user.login,
    branch: pr.head.ref,
    fromFork: pr.head.repo?.full_name !== repo,
  });
  await report(result.state, result.description);
  return result;
}

export function createRequest({ apiUrl, token, fetchImpl = fetch }) {
  return async (method, path, body, { allow404 = false } = {}) => {
    const response = await fetchImpl(`${apiUrl}${path}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: body && JSON.stringify(body),
    });
    if (response.status === 404 && allow404) return undefined;
    if (!response.ok) throw new Error(`${method} ${path} returned ${response.status}`);
    return response.json();
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  const result = await run({
    event: JSON.parse(await readFile(env.GITHUB_EVENT_PATH, "utf8")),
    repo: env.GITHUB_REPOSITORY,
    runUrl: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
    request: createRequest({ apiUrl: env.GITHUB_API_URL, token: env.GITHUB_TOKEN }),
  });
  console.log(`${result.state}: ${result.description}`);
}
