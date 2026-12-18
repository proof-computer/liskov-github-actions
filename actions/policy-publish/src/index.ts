import { readFile } from "node:fs/promises";
import path from "node:path";

import * as core from "@actions/core";

import { parseDryRunOnly, publishPolicy } from "./runtime.js";

async function run(): Promise<void> {
  const workspace = process.env.GITHUB_WORKSPACE || process.cwd();
  const outputs = await publishPolicy({
    applicationId: core.getInput("application-id", { required: true }),
    manifestPath: core.getInput("manifest-path", { required: true }),
    artifactDigest: core.getInput("artifact-digest", { required: true }),
    liskovUrl: core.getInput("liskov-url") || "https://api.liskov.proof.computer",
    audience: core.getInput("audience") || "liskov-policy-publish",
    dryRunOnly: parseDryRunOnly(core.getInput("dry-run-only") || "false")
  }, {
    readFile: (file) => readFile(path.resolve(workspace, file), "utf8"),
    getIdToken: (audience) => core.getIDToken(audience),
    fetchImpl: fetch,
    mask: (value) => core.setSecret(value),
    log: (message) => core.info(message),
    summarize: async (markdown) => {
      await core.summary.addRaw(markdown).write();
    }
  });
  core.setOutput("policy-version", outputs["policy-version"]);
  core.setOutput("active-pointer-version", outputs["active-pointer-version"]);
  core.setOutput("outcome", outputs.outcome);
}

run().catch((error) => core.setFailed(error instanceof Error ? error.message : String(error)));
