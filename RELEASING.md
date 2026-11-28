# Releasing

One tag publishes everything: `git tag v0.3.0 && git push origin v0.3.0`.
The `release` workflow then

1. builds the native library for linux-x64, linux-arm64, win-x64, win-x86, osx-arm64 and osx-x64 (Linux on Ubuntu 22.04, so it runs on glibc 2.35 and newer),
2. packs every SDK with all libraries bundled (`scripts/stage-natives.mjs` puts each library where that SDK's loader looks) and stamps the tag version into all manifests (`scripts/set-version.mjs`),
3. installs the packed npm tarball and Python wheel on Ubuntu (x64 and arm64), Windows and macOS, and renders the golden invoice from the installed packages (HTML and PDF must be byte-identical),
4. attaches everything to a GitHub release and publishes to the registries you have enabled.

Dry run without publishing: Actions → release → Run workflow (default version `0.0.0-rc1`).

## One-time setup

| Registry | What to set up |
|---|---|
| npm (`@syncmachine/reportdesigner`) | create the `syncmachine` organisation on npmjs.com (the package scope must match an organisation you own); CI uses `npm stage publish`, so approve each staged version on npmjs.com with 2FA, add an automation token as the repository secret `NPM_TOKEN` |
| NuGet (`ReportDesigner`) | trusted publishing: nuget.org → your name → Trusted Publishing → add policy (repository owner `arifulalam`, repository `ReportDesigner`, workflow `release.yml`); then add the repository **variable** `NUGET_USER` = your nuget.org profile name (not email). An `NUGET_API_KEY` secret still works as a fallback |
| PyPI (`reportdesigner`) | on pypi.org add a *trusted publisher* (owner `arifulalam`, repository `ReportDesigner`, workflow `release.yml`), then set the repository variable `PUBLISH_PYPI` to `true` |
| Maven Central (`io.github.arifulalam:reportdesigner`) | central.sonatype.com (sign in with GitHub; the `io.github.arifulalam` namespace is verified automatically) -> Generate User Token -> secrets `MAVEN_CENTRAL_USERNAME`, `MAVEN_CENTRAL_PASSWORD`; a GPG key published to keyserver.ubuntu.com -> secrets `MAVEN_GPG_PRIVATE_KEY`, `MAVEN_GPG_PASSPHRASE`. After the `maven` job, click **Publish** at central.sonatype.com/publishing |
| Packagist (via `arifulalam/reportdesigner-php`) | secret `PHP_REPO_TOKEN`: fine-grained token limited to that repo, Contents read+write. The `publish` job pushes each release there; on packagist.org submit `https://github.com/arifulalam/reportdesigner-php` once |
| crates.io (`rdnext-core`, `reportdesigner`) | log in to crates.io with GitHub, create an API token with *publish-new* and *publish-update* scopes, add it as the secret `CARGO_REGISTRY_TOKEN`; the `crates` job publishes the engine, then the SDK. Check both names are free first (`cargo search reportdesigner`) |

Packages published without their registry being set up are simply skipped; nothing fails.

## First release checklist

Do these in order; each takes minutes except the Maven namespace.

1. **Dry run first.** Actions → release → *Run workflow* with the default `0.0.0-rc1`. It builds all six natives, packs every SDK, installs the npm tarball and wheel on Ubuntu (x64 and arm64), Windows and macOS and compares the golden invoice byte for byte. Nothing is published. Fix anything red before touching accounts.
2. **Check the names are yours to take** (checked 2026-11-26 from CI-side tooling where reachable):
   - PyPI `reportdesigner`: free at the time of checking. Register it by publishing, or create the *pending trusted publisher* first (below).
   - npm `@syncmachine/*`: a scope can only be used by creating the organisation `syncmachine` (free for public packages).
   - NuGet `ReportDesigner`: could not be checked automatically. Open `https://www.nuget.org/packages/ReportDesigner`; if it is taken, rename the package id in `dotnet/src/ReportDesigner/ReportDesigner.csproj` (for example `ReportDesigner.Net` or a prefix you reserve) before tagging, because ids cannot be changed after publishing.
3. **npm**: create the `syncmachine` organisation, create a granular token (Granular token, publish rights to the org's packages), store it as the repository secret `NPM_TOKEN`.
4. **NuGet**: set up the trusted-publishing policy and the `NUGET_USER` variable (see the table).
5. **PyPI**: pypi.org → Publishing → *Add a pending publisher*: project `reportdesigner`, owner `arifulalam`, repository `ReportDesigner`, workflow `release.yml`, environment blank. Then set the repository variable `PUBLISH_PYPI` to `true` (Settings → Secrets and variables → Actions → Variables).
6. **crates.io**: add `CARGO_REGISTRY_TOKEN` (see the table). The first publish of a name claims it, so confirm `reportdesigner` and `rdnext-core` are free. Rename in `crates/*/Cargo.toml` if not.
6b. **Packagist**: set the secret `PHP_REPO_TOKEN`, run a release so `arifulalam/reportdesigner-php` gets its first tag, then submit `https://github.com/arifulalam/reportdesigner-php` at packagist.org (package name `reportdesigner/reportdesigner`) and enable the GitHub hook it offers so new tags appear automatically.
7. **Maven Central**: namespace `io.github.arifulalam` (verified through GitHub), secrets `MAVEN_CENTRAL_USERNAME`, `MAVEN_CENTRAL_PASSWORD`, `MAVEN_GPG_PRIVATE_KEY`, `MAVEN_GPG_PASSPHRASE` (see the table). The `maven` job uploads the signed bundle; click **Publish** at central.sonatype.com/publishing to release it (it is deliberately not automatic).
8. **Tag**: `git tag v0.3.0 && git push origin v0.3.0`. Watch the run; the GitHub release is created first, registries follow. If a registry step fails, fix the secret and re-run only that job; versions already published are skipped by the tooling or can be bumped to `v0.3.1`.
9. **Smoke test as a user**, on a clean machine: `npm i @syncmachine/reportdesigner`, `pip install reportdesigner`, `dotnet add package ReportDesigner`; render the sample invoice and compare with `sdk/fixtures/invoice.golden.pdf`.

## Every release afterwards

1. Push your work to `main` and wait for `ci` to pass (it is cheap: Linux only).
2. `git tag vX.Y.Z && git push origin vX.Y.Z`. One tag runs the whole matrix, so tag only when you mean to release.
3. After the run is green:
   - **npm**: npmjs.com -> your package -> *Staged Packages* -> Approve (needs your 2FA). The CI token can only stage.
   - **Maven Central**: central.sonatype.com/publishing -> the deployment -> Publish. Public after about 15-30 minutes, and permanent.
   - **Packagist** and the rest need nothing: the split repo gets the tag, Packagist follows through its hook.
4. If one registry job fails, fix the cause and push a **new** tag (re-running a job uses the files of the old tag, and published versions can never be reused).

## Lessons from the first releases

- A job re-run uses the workflow and files of the original tag; a code fix needs a new tag.
- `npm publish dist/x.tgz` is read as a GitHub repository; use `./dist/x.tgz`.
- PyPI rejects folders that contain non-Python files; the workflow uploads a folder with only the wheel.
- A PyPI pending publisher with an *environment name* needs the job to declare the same `environment:`; ours uses `pypi`.
- crates.io packages cannot read files outside the crate, so shared data is copied in (`npm run sync:manifest`).
- Old `central-publishing-maven-plugin` versions crash on Central's newer status reply; keep it at 0.11 or later.
- Private repositories have a monthly Actions quota (macOS 10x, Windows 2x, arm64 metered); the repository is public now, which removes it.

## Notes

- The Python wheel is one `py3-none-any` wheel that carries all platform libraries (about 1.5 MB each). Per-platform manylinux wheels can come later.
- The `osx-x64` library is cross-compiled on an Apple-silicon runner and is not run in CI.
- All packages must share one ABI version (`rd_abi_version`); each loader refuses a library with a different one.
