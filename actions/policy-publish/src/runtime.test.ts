import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  parseDryRunOnly,
  publishPolicy,
  type PolicyPublishDependencies,
  type PolicyPublishInputs
} from "./runtime.js";

const DIGEST = `sha256:${"ab".repeat(32)}`;
const DRY_TOKEN = "dry-run-token-9f3c1a";
const PUBLISH_TOKEN = "publish-token-9f3c1a";
const URL = "https://api.liskov.proof.computer/api/applications/app-1/policy-versions/github";

const DOCUMENT = {
  applicationId: "app-1",
  release: { mode: "source" },
  schema: "proof.liskov.application-manifest",
  schemaVersion: 6
};

describe("policy-publish", () => {
  it("dry-runs, then publishes with the fence the dry run read", async () => {
    const session = startSession((requests) =>
      requests.length === 1 ? dryRunBody() : publishBody()
    );

    const outputs = await publishPolicy(inputs(), session.dependencies);

    assert.equal(session.requests.length, 2);
    assert.deepEqual(session.audiences, ["liskov-policy-publish", "liskov-policy-publish"]);
    assert.deepEqual(session.requests.map((request) => request.url), [URL, URL]);
    assert.deepEqual(session.requests[0]?.body, {
      manifestPath: ".liskov/app.json",
      document: DOCUMENT,
      artifactDigest: DIGEST,
      dryRun: true
    });
    assert.equal(session.requests[0]?.authorization, `Bearer ${DRY_TOKEN}`);
    assert.deepEqual(session.requests[1]?.body, {
      manifestPath: ".liskov/app.json",
      document: DOCUMENT,
      artifactDigest: DIGEST,
      dryRun: false,
      expectedActivePointerVersion: 7
    });
    assert.equal(session.requests[1]?.authorization, `Bearer ${PUBLISH_TOKEN}`);
    assert.deepEqual(outputs, {
      "policy-version": "pv-1",
      "active-pointer-version": "8",
      outcome: "advanced"
    });
    assert.match(session.summaries.join("\n"), /policy-version: pv-1/);
    assert.match(session.summaries.join("\n"), /active-pointer-version: 8/);
    assert.match(session.summaries.join("\n"), /outcome: advanced/);
    session.assertTokenUnprinted();
  });

  it("dry-run-only publishes nothing", async () => {
    const session = startSession(() => dryRunBody());

    const outputs = await publishPolicy({ ...inputs(), dryRunOnly: true }, session.dependencies);

    assert.equal(session.requests.length, 1);
    assert.equal(session.requests[0]?.body.dryRun, true);
    assert.equal("expectedActivePointerVersion" in (session.requests[0]?.body ?? {}), false);
    assert.deepEqual(session.audiences, ["liskov-policy-publish"]);
    assert.deepEqual(outputs, {
      "policy-version": "pv-dry",
      "active-pointer-version": "7",
      outcome: "dry_run"
    });
    session.assertTokenUnprinted();
  });

  it("local refusals send nothing", async () => {
    const cases: Array<{ document?: unknown; text?: string; digest?: string; message: RegExp }> = [
      {
        document: { ...DOCUMENT, release: { mode: "pinned" } },
        message: /release\.mode must be source/u
      },
      {
        document: { ...DOCUMENT, applicationId: "other-app" },
        message: /applicationId differs from app-1/u
      },
      {
        text: "{",
        message: /is not JSON/u
      },
      {
        digest: "abc123",
        message: /artifact-digest must be sha256:/u
      }
    ];

    for (const item of cases) {
      const session = startSession(() => {
        throw new Error("stub must not be called");
      });
      const files = new Map<string, string>();
      if (item.text !== undefined) files.set(".liskov/app.json", item.text);
      if (item.document !== undefined) files.set(".liskov/app.json", JSON.stringify(item.document));
      session.dependencies.readFile = async (file) => {
        const text = files.get(file);
        if (text === undefined) throw new Error(`missing ${file}`);
        return text;
      };
      await assert.rejects(
        publishPolicy(
          { ...inputs(), artifactDigest: item.digest ?? DIGEST },
          session.dependencies
        ),
        item.message
      );
      assert.equal(session.requests.length, 0);
      assert.deepEqual(session.audiences, []);
      session.assertTokenUnprinted();
    }
  });

  it("a server refusal fails the step with its code and reason and does not publish", async () => {
    const session = startSession(() => ({
      ok: false,
      error: "workflow_publish_disabled",
      reason: "workflow publishing is off"
    }), 403);

    await assert.rejects(
      publishPolicy(inputs(), session.dependencies),
      /policy publish refused with HTTP 403 \(workflow_publish_disabled: workflow publishing is off\)/u
    );
    assert.equal(session.requests.length, 1);
    assert.equal(session.requests[0]?.body.dryRun, true);
    assert.deepEqual(session.audiences, ["liskov-policy-publish"]);
    session.assertTokenUnprinted();
  });

  it("never prints the token, including when a refusal repeats it", async () => {
    const session = startSession(() => ({
      ok: false,
      error: "workflow_publish_disabled",
      reason: `bearer ${DRY_TOKEN} was rejected`
    }), 403);

    const error = await publishPolicy(inputs(), session.dependencies).catch((caught: unknown) => caught);
    assert.ok(error instanceof Error);
    assert.match(error.message, /workflow_publish_disabled/u);
    assert.equal(error.message.includes(DRY_TOKEN), false);
    assert.match(error.message, /\[REDACTED\]/u);
    session.assertTokenUnprinted();
  });

  it("parses dry-run-only as a boolean", () => {
    assert.equal(parseDryRunOnly("false"), false);
    assert.equal(parseDryRunOnly(""), false);
    assert.equal(parseDryRunOnly("true"), true);
    assert.throws(() => parseDryRunOnly("yes"), /dry-run-only must be true or false/u);
  });
});

interface RecordedRequest {
  url: string;
  authorization: string | null;
  body: Record<string, unknown>;
}

function startSession(
  respond: (requests: readonly RecordedRequest[]) => unknown,
  status = 200
): {
  dependencies: PolicyPublishDependencies;
  requests: RecordedRequest[];
  audiences: string[];
  summaries: string[];
  assertTokenUnprinted: () => void;
} {
  const requests: RecordedRequest[] = [];
  const audiences: string[] = [];
  const logs: string[] = [];
  const summaries: string[] = [];
  const files = new Map<string, string>([[".liskov/app.json", JSON.stringify(DOCUMENT)]]);
  let minted = 0;
  const dependencies: PolicyPublishDependencies = {
    readFile: async (file) => {
      const text = files.get(file);
      if (text === undefined) throw new Error(`missing ${file}`);
      return text;
    },
    getIdToken: async (audience) => {
      audiences.push(audience);
      minted += 1;
      return minted === 1 ? DRY_TOKEN : PUBLISH_TOKEN;
    },
    fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push({
        url: String(input),
        authorization: new Headers(init?.headers).get("authorization"),
        body
      });
      return Response.json(respond(requests), { status });
    }) as typeof fetch,
    mask: () => undefined,
    log: (message) => logs.push(message),
    summarize: (markdown) => {
      summaries.push(markdown);
    }
  };
  return {
    dependencies,
    requests,
    audiences,
    summaries,
    assertTokenUnprinted: () => {
      const printed = [...logs, ...summaries].join("\n");
      assert.equal(printed.includes(DRY_TOKEN), false);
      assert.equal(printed.includes(PUBLISH_TOKEN), false);
    }
  };
}

function inputs(): PolicyPublishInputs {
  return {
    applicationId: "app-1",
    manifestPath: ".liskov/app.json",
    artifactDigest: DIGEST,
    liskovUrl: "https://api.liskov.proof.computer",
    audience: "liskov-policy-publish",
    dryRunOnly: false
  };
}

function dryRunBody(): Record<string, unknown> {
  return {
    ok: true,
    dryRun: true,
    expectedActivePointerVersion: 7,
    policyVersion: {
      policyVersionId: "pv-dry",
      activePointerVersion: 7,
      outcome: "preview"
    }
  };
}

function publishBody(): Record<string, unknown> {
  return {
    ok: true,
    policyVersion: {
      policyVersionId: "pv-1",
      activePointerVersion: 8,
      outcome: "advanced"
    }
  };
}
