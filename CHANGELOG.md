# Changelog

## v2.6.0

- **`policy-publish` dry-runs, then publishes, a workflow's own source release**
  (BKLG-20261217-gwwk, ADR-0333). The step reads the checkout document, refuses
  locally when it is not a source release for the named application, and posts
  twice to `POST /api/applications/{id}/policy-versions/github` with a fresh
  GitHub OIDC token each time. The second post carries the dry run's
  `expectedActivePointerVersion`. An organization admin must turn workflow
  publishing on for the application's source binding first; until then the
  server refuses the publish.

- **`artifact-pin-attest` sends the authored document** on
  `proof.liskov.github-source-artifact.v1`, so a bundle build can be published
  by its workflow. The V4 pin body is unchanged.

## v2.5.0

- **The vendored policy-client bundle publishes V6.** It registers V6
  application manifests for source publication beside V5, so
  `acurast-app.yml` and `artifact-pin-attest` accept a V6 source document;
  V7 stays refused. The server still decides when V6 is accepted
  (BKLG-20261123-i021).

- The bundle is the V6 native-health release: native image ingress needs an
  HTTP readiness probe, and an `exec` probe is refused while a TCP probe is
  accepted (BKLG-20261126-jxd4). Bundle source digest
  `sha256:4f5cba9d543ac34938f52d388f0ccbb5b8e1d457536386c6f0459ffd4c65249b`,
  from liskov-rs `bbb0dbe`. V5 callers are unchanged.

## v2.4.0

- **Reused IPFS CIDs are verified through PROOF's gateway by default.**
  Set `ipfs-gateway-url` to override it. The pin step fails before writing a
  manifest if the gateway cannot serve the exact local artifact bytes within
  four attempts.

- The vendored policy-client bundle is the V6 contract, which refuses an
  authored booking (BKLG-20261107-rs1z, BKLG-20261118-b0q6). V5 callers are
  unchanged.

- The SPDX license identifier is now `FSL-1.1-ALv2`. The license terms are unchanged
  (ADR-0317).

## v2.3.1

- **Liskov uploads send only the `file` part.** The `ipfs-pin` default path
  in `v2.3.0` also sent `pinataOptions` and `pinataMetadata`, which PROOF's
  upload service refuses with `LIA4010` ("Upload request includes unexpected
  non-file fields"). Every `@v2` build without `ipfs-endpoint` failed at the
  pin step. The upload token already fixes CIDv0. The `ipfs-endpoint` proxy
  path keeps the Pinata fields.

## v2.3.0

- **`ipfs-pin` uploads through Liskov-issued upload intents by default**
  (BKLG-20261006-tae2, ADR-0180, ADR-0222). `acurast-app.yml` and `ipfs-pin`
  require `organization-id` on that path. `ipfs-endpoint` selects the Acurast
  proxy explicitly.

- **V4 manifest import is removed** (BKLG-20261013-zczc, closing V4 import
  under BKLG-20260907-3xu0). Liskov refuses new V4 imports, and no `@v2`
  caller used these surfaces:
  - `.github/workflows/policy-sync.yml` is deleted.
  - `actions/policy-import` is deleted, together with `actions/shared`'s
    `source-publication` module, whose only consumer it was.
  - `runtime-image-upload` loses its V4 mode. The `authored-digest` and
    `release-intent-digest` inputs are gone, `manifest-path` (a V5 source
    document) is required, and the session is always opened with
    `proof.liskov.runtime-image-source-upload-session.v1`. The seven
    source-evidence outputs are always set.
- To author an application now, run `proof liskov application create`, then
  bind its source with `application source-binding set`, then publish a V5
  manifest with `application policy publish`. `@v1` (frozen at `v1.3.2`) still
  carries the retired V4 import path, which Liskov refuses.
- `bootstrap-mode` is unchanged and defaults to `standard`.

## v2.2.0

- **`runtime-image.yml` and `cargo-runtime-image.yml` upload a V5 source
  document and import nothing** (BKLG-20261008-v5rb). `manifest-path` is now a
  repo-relative V5 source document (`release.mode: source`,
  `runtime.kind: native_image`); the `policy-import` step is removed from both
  workflows and the upload step passes `manifest-path`. A caller that still
  builds from a V4 manifest stays on `@v1`, which keeps the V4 import path
  until V4 import closes, and moves to `@v2` together with a V5 document.
- `runtime-image-upload` gains the `manifest-path` input. With it the action
  validates the document with the bundled policy client, opens the session
  with `{domain: "proof.liskov.runtime-image-source-upload-session.v1",
  manifestPath, document}`, and requires the session to echo the authored
  digest and manifest path before uploading. `authored-digest` and
  `release-intent-digest` are no longer required: they are the V4 mode,
  unchanged, mutually exclusive with `manifest-path`, and removed when V4
  import closes. Exactly one mode is required.
- Seven new outputs on the action and both workflows carry the build evidence
  of a V5 publication, read from the finalize response: `artifact-digest` (the
  bootstrap bundle digest), `source-repository`, `source-ref`, `source-commit`,
  `source-workflow-identity`, `binding-revision` and `revocation-epoch`. They
  are empty in V4 mode. Publish afterwards with
  `proof liskov application policy publish <app> --file <document>
  --artifact-digest <artifact-digest> --binding-revision <binding-revision>
  --revocation-epoch <revocation-epoch> --source-ref <source-ref>
  --source-commit <source-commit> --workflow-identity
  <source-workflow-identity> --expected-pointer-version <n> --yes`, or with a
  `pinned` document naming `artifact-digest`.
- **Required server release:** the Liskov control plane must carry
  BKLG-20261008-k2hx (liskov-rs #1632), which adds the V5 arm of the
  runtime-image upload-session and finalize routes. Against an older server
  the V5 mode fails closed at the upload session with `domain_mismatch`.
- Generate deterministic CycloneDX SBOMs from `Cargo.lock` when no
  `pnpm-lock.yaml` is present. Registry crates use Cargo package URLs and
  lockfile SHA-256 checksums; path and git crates have no hash. Existing pnpm
  SBOM bytes are unchanged.
- Add the optional `source-assurance` input to `cargo-runtime-image.yml`,
  defaulting to `false`, and expose `source-digest` and relative `sbom-path`
  outputs when enabled.
- Expose `sbom-path` from the source-assurance action, support its default
  repository-root directory, and reject untracked or staged stale SBOMs.
