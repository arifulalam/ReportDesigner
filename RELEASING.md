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
| npm (`@syncmachine/reportdesigner`) | create the `@reportdesigner` organisation on npmjs.com, add an automation token as the repository secret `NPM_TOKEN` |
| NuGet (`ReportDesigner`) | trusted publishing: nuget.org → your name → Trusted Publishing → add policy (repository owner `arifulalam`, repository `ReportDesigner`, workflow `release.yml`); then add the repository **variable** `NUGET_USER` = your nuget.org profile name (not email). An `NUGET_API_KEY` secret still works as a fallback |
| PyPI (`reportdesigner`) | on pypi.org add a *trusted publisher* (owner `arifulalam`, repository `ReportDesigner`, workflow `release.yml`), then set the repository variable `PUBLISH_PYPI` to `true` |
| Maven Central (`dev.reportdesigner:reportdesigner`) | needs a verified namespace on central.sonatype.com and GPG signing; not automated yet. The jar with all libraries is attached to every GitHub release |
| crates.io (`rdnext-core`, `reportdesigner`) | log in to crates.io with GitHub, create an API token with *publish-new* and *publish-update* scopes, add it as the secret `CARGO_REGISTRY_TOKEN`; the `crates` job publishes the engine, then the SDK. Check both names are free first (`cargo search reportdesigner`) |
| Packagist (`reportdesigner/reportdesigner`) | submit the repository URL once; Packagist reads versions from git tags. Binaries are not in git, so PHP users take `reportdesigner-php-<version>.zip` from the release (it contains `src/` and every `native/<os>-<arch>/` library) |

Packages published without their registry being set up are simply skipped; nothing fails.

## First release checklist

Do these in order; each takes minutes except the Maven namespace.

1. **Dry run first.** Actions → release → *Run workflow* with the default `0.0.0-rc1`. It builds all six natives, packs every SDK, installs the npm tarball and wheel on Ubuntu (x64 and arm64), Windows and macOS and compares the golden invoice byte for byte. Nothing is published. Fix anything red before touching accounts.
2. **Check the names are yours to take** (checked 2026-11-26 from CI-side tooling where reachable):
   - PyPI `reportdesigner`: free at the time of checking. Register it by publishing, or create the *pending trusted publisher* first (below).
   - npm `@reportdesigner/*`: no package exists, but a scope can only be claimed by creating the organisation, so do that now (free for public packages).
   - NuGet `ReportDesigner`: could not be checked automatically. Open `https://www.nuget.org/packages/ReportDesigner`; if it is taken, rename the package id in `dotnet/src/ReportDesigner/ReportDesigner.csproj` (for example `ReportDesigner.Net` or a prefix you reserve) before tagging, because ids cannot be changed after publishing.
   - Packagist `reportdesigner/reportdesigner`: free if the submit form accepts the repository.
3. **npm**: create the `reportdesigner` organisation, create an *automation* token (Granular token, publish rights to the org's packages), store it as the repository secret `NPM_TOKEN`.
4. **NuGet**: set up the trusted-publishing policy and the `NUGET_USER` variable (see the table).
5. **PyPI**: pypi.org → Publishing → *Add a pending publisher*: project `reportdesigner`, owner `arifulalam`, repository `ReportDesigner`, workflow `release.yml`, environment blank. Then set the repository variable `PUBLISH_PYPI` to `true` (Settings → Secrets and variables → Actions → Variables).
6. **crates.io**: add `CARGO_REGISTRY_TOKEN` (see the table). The first publish of a name claims it, so confirm `reportdesigner` and `rdnext-core` are free. Rename in `crates/*/Cargo.toml` if not.
6b. **Packagist**: submit `https://github.com/arifulalam/ReportDesigner`; enable the GitHub hook it offers so new tags appear by themselves.
7. **Maven Central** (can wait for a later release, the jar is on every GitHub release meanwhile). Sonatype only verifies a namespace you can prove you own:
   - `dev.reportdesigner` requires control of the domain `reportdesigner.dev` (a DNS TXT record). If you do not own it, use `io.github.arifulalam`, which Sonatype verifies by asking for a temporary public repository on your GitHub account. The Java package names inside the jar need not change; only `groupId` in `sdk/java/pom.xml` and the install snippet in `sdk/README.md` do.
   - Then: create a Central Portal user token and a GPG key (`gpg --full-generate-key`, publish the public key to keys.openpgp.org), and add `CENTRAL_USERNAME`, `CENTRAL_PASSWORD`, `GPG_PRIVATE_KEY`, `GPG_PASSPHRASE` as secrets. The signing and `central-publishing-maven-plugin` step is the one piece not wired into the workflow yet; ask for it once the namespace shows *Verified*.
8. **Tag**: `git tag v0.3.0 && git push origin v0.3.0`. Watch the run; the GitHub release is created first, registries follow. If a registry step fails, fix the secret and re-run only that job; versions already published are skipped by the tooling or can be bumped to `v0.3.1`.
9. **Smoke test as a user**, on a clean machine: `npm i @syncmachine/reportdesigner`, `pip install reportdesigner`, `dotnet add package ReportDesigner`; render the sample invoice and compare with `sdk/fixtures/invoice.golden.pdf`.

## Notes

- The Python wheel is one `py3-none-any` wheel that carries all platform libraries (about 1.5 MB each). Per-platform manylinux wheels can come later.
- The `osx-x64` library is cross-compiled on an Apple-silicon runner and is not run in CI.
- All packages must share one ABI version (`rd_abi_version`); each loader refuses a library with a different one.
