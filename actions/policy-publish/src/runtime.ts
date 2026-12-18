// Dry-run, then publish, the caller's own source release.
// A second getIDToken is required: the publish call carries a fresh bearer,
// and expectedActivePointerVersion is the fence the dry run just read.

export interface PolicyPublishInputs {
  applicationId: string;
  manifestPath: string;
  artifactDigest: string;
  liskovUrl: string;
  audience: string;
  dryRunOnly: boolean;
}

export interface PolicyPublishDependencies {
  readFile(path: string): Promise<string>;
  getIdToken(audience: string): Promise<string>;
  fetchImpl: typeof fetch;
  mask(value: string): void;
  log(message: string): void;
  summarize(markdown: string): void | Promise<void>;
}

export interface PolicyPublishOutputs {
  "policy-version": string;
  "active-pointer-version": string;
  outcome: string;
}

const ARTIFACT_DIGEST = /^sha256:[0-9a-f]{64}$/u;

export function parseDryRunOnly(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  if (normalized === "" || normalized === "false") return false;
  if (normalized === "true") return true;
  throw new Error("dry-run-only must be true or false");
}

export async function publishPolicy(
  rawInputs: PolicyPublishInputs,
  dependencies: PolicyPublishDependencies
): Promise<PolicyPublishOutputs> {
  const sensitive = new Set<string>();
  const mask = (value: string): string => {
    if (value.length > 0) {
      sensitive.add(value);
      dependencies.mask(value);
    }
    return value;
  };

  try {
    const inputs = validateInputs(rawInputs);
    const document = loadSourceDocument(
      inputs.manifestPath,
      inputs.applicationId,
      await readManifest(inputs.manifestPath, dependencies)
    );
    const url = publicationUrl(inputs.liskovUrl, inputs.applicationId);
    const shared = {
      manifestPath: inputs.manifestPath,
      document,
      artifactDigest: inputs.artifactDigest
    };

    const dryRunToken = await mint(inputs.audience, dependencies, mask);
    const dryRun = await postPublication(
      dependencies,
      url,
      dryRunToken,
      { ...shared, dryRun: true },
      sensitive
    );
    if (inputs.dryRunOnly) {
      return await report(outputsFrom(dryRun, "dry_run"), dependencies);
    }

    const expectedActivePointerVersion = requiredFence(dryRun);
    const publishToken = await mint(inputs.audience, dependencies, mask);
    const published = await postPublication(
      dependencies,
      url,
      publishToken,
      { ...shared, dryRun: false, expectedActivePointerVersion },
      sensitive
    );
    return await report(outputsFrom(published, "published"), dependencies);
  } catch (error) {
    throw new Error(redact(error instanceof Error ? error.message : String(error), sensitive));
  }
}

async function report(
  outputs: PolicyPublishOutputs,
  dependencies: PolicyPublishDependencies
): Promise<PolicyPublishOutputs> {
  const markdown = [
    `policy-version: ${outputs["policy-version"]}`,
    `active-pointer-version: ${outputs["active-pointer-version"]}`,
    `outcome: ${outputs.outcome}`,
    ""
  ].join("\n");
  dependencies.log(markdown.trimEnd());
  await dependencies.summarize(markdown);
  return outputs;
}

async function mint(
  audience: string,
  dependencies: PolicyPublishDependencies,
  mask: (value: string) => string
): Promise<string> {
  const token = mask(await dependencies.getIdToken(audience));
  if (token.length === 0) throw new Error("GitHub OIDC token is empty");
  return token;
}

async function readManifest(
  manifestPath: string,
  dependencies: PolicyPublishDependencies
): Promise<string> {
  try {
    return await dependencies.readFile(manifestPath);
  } catch (error) {
    throw new Error(
      `could not read manifest ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

async function postPublication(
  dependencies: PolicyPublishDependencies,
  url: string,
  token: string,
  body: Record<string, unknown>,
  sensitive: Set<string>
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await dependencies.fetchImpl(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
        "content-type": "application/json"
      },
      body: JSON.stringify(body)
    });
  } catch (error) {
    throw new Error(
      redact(
        `policy publish request failed: ${error instanceof Error ? error.message : String(error)}`,
        sensitive
      )
    );
  }

  const responseText = await response.text();
  let parsed: unknown;
  try {
    parsed = responseText ? JSON.parse(responseText) : {};
  } catch {
    throw new Error(
      `policy publish failed with HTTP ${response.status} and a non-JSON response`
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`policy publish failed with HTTP ${response.status} and a non-object response`);
  }
  const record = parsed as Record<string, unknown>;
  if (!response.ok || record.ok === false) {
    throw new Error(refusalMessage(response.status, record, sensitive));
  }
  if (record.ok !== true) {
    throw new Error(`policy publish failed with HTTP ${response.status} and no ok: true`);
  }
  return record;
}

function refusalMessage(
  status: number,
  record: Record<string, unknown>,
  sensitive: Set<string>
): string {
  const errorCode = boundedText(record.error) ?? "request_failed";
  const reason = boundedText(record.reason);
  const detail = reason ? `${errorCode}: ${reason}` : errorCode;
  return redact(`policy publish refused with HTTP ${status} (${detail})`, sensitive);
}

function outputsFrom(
  body: Record<string, unknown>,
  kind: "dry_run" | "published"
): PolicyPublishOutputs {
  const policyVersion = recordField(body.policyVersion, "policyVersion");
  const outcome = kind === "dry_run"
    ? "dry_run"
    : requiredText(policyVersion.outcome, "policyVersion.outcome");
  return {
    "policy-version": requiredText(policyVersion.policyVersionId, "policyVersion.policyVersionId"),
    "active-pointer-version": String(
      requiredCounter(policyVersion.activePointerVersion, "policyVersion.activePointerVersion")
    ),
    outcome
  };
}

function requiredFence(body: Record<string, unknown>): number {
  return requiredCounter(
    body.expectedActivePointerVersion,
    "expectedActivePointerVersion"
  );
}

function validateInputs(input: PolicyPublishInputs): PolicyPublishInputs {
  return {
    applicationId: nonEmpty(input.applicationId, "application-id"),
    manifestPath: repositoryPath(input.manifestPath),
    artifactDigest: requireArtifactDigest(input.artifactDigest),
    liskovUrl: normalizedBaseUrl(input.liskovUrl),
    audience: nonEmpty(input.audience, "audience"),
    dryRunOnly: input.dryRunOnly
  };
}

function requireArtifactDigest(value: string): string {
  const digest = value.trim();
  if (!ARTIFACT_DIGEST.test(digest)) {
    throw new Error("artifact-digest must be sha256: followed by 64 hexadecimal characters");
  }
  return digest;
}

function loadSourceDocument(
  manifestPath: string,
  applicationId: string,
  text: string
): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `manifest ${manifestPath} is not JSON (${error instanceof Error ? error.message : String(error)})`
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`manifest ${manifestPath} must be a JSON object`);
  }
  const document = parsed as Record<string, unknown>;
  if (document.applicationId !== applicationId) {
    throw new Error(`manifest ${manifestPath} applicationId differs from ${applicationId}`);
  }
  const release = document.release;
  const mode = release !== null && typeof release === "object" && !Array.isArray(release)
    ? (release as Record<string, unknown>).mode
    : undefined;
  if (mode !== "source") {
    throw new Error(`manifest ${manifestPath} release.mode must be source`);
  }
  return document;
}

function publicationUrl(baseUrl: string, applicationId: string): string {
  const url = new URL(baseUrl);
  const route = `/api/applications/${encodeURIComponent(applicationId)}/policy-versions/github`;
  url.pathname = `${url.pathname.replace(/\/+$/u, "")}${route}`;
  return url.toString();
}

function normalizedBaseUrl(value: string): string {
  const url = new URL(nonEmpty(value, "liskov-url"));
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("liskov-url must use http or https");
  }
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/+$/u, "");
}

function repositoryPath(value: string): string {
  const candidate = value.trim();
  if (
    candidate.length === 0
    || candidate.length > 512
    || /[\\\r\n\u0000]/u.test(candidate)
    || candidate.startsWith("/")
    || candidate.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new Error("manifest-path must be a safe repository-relative path");
  }
  return candidate;
}

function nonEmpty(value: string, field: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${field} is required`);
  return trimmed;
}

function recordField(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0 || /[\r\n\u0000]/u.test(value)) {
    throw new Error(`${field} must be a non-empty control-character-free string`);
  }
  return value;
}

function requiredCounter(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${field} must be a non-negative safe integer`);
  }
  return value;
}

function boundedText(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0 || value.length > 500) return undefined;
  return /[\r\n\u0000]/u.test(value) ? undefined : value;
}

function redact(message: string, sensitive: Set<string>): string {
  let redacted = message;
  for (const value of sensitive) {
    redacted = redacted.replaceAll(value, "[REDACTED]");
  }
  return redacted;
}
