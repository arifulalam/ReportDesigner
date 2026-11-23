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
| npm (`@reportdesigner/node`) | create the `@reportdesigner` organisation on npmjs.com, add an automation token as the repository secret `NPM_TOKEN` |
| NuGet (`ReportDesigner`) | create an API key on nuget.org scoped to the package, add it as the secret `NUGET_API_KEY` |
| PyPI (`reportdesigner`) | on pypi.org add a *trusted publisher* (owner `arifulalam`, repository `ReportDesigner`, workflow `release.yml`), then set the repository variable `PUBLISH_PYPI` to `true` |
| Maven Central (`dev.reportdesigner:reportdesigner`) | needs a verified namespace on central.sonatype.com and GPG signing; not automated yet. The jar with all libraries is attached to every GitHub release |
| Packagist (`reportdesigner/reportdesigner`) | submit the repository URL once; Packagist reads versions from git tags. Binaries are not in git, so PHP users take `reportdesigner-php-<version>.zip` from the release (it contains `src/` and every `native/<os>-<arch>/` library) |

Packages published without their registry being set up are simply skipped; nothing fails.

## Notes

- The Python wheel is one `py3-none-any` wheel that carries all platform libraries (about 1.5 MB each). Per-platform manylinux wheels can come later.
- The `osx-x64` library is cross-compiled on an Apple-silicon runner and is not run in CI.
- All packages must share one ABI version (`rd_abi_version`); each loader refuses a library with a different one.
