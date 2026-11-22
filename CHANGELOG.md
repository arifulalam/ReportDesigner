# Changelog

Tier changes (a feature moving between community, pro and enterprise) are recorded here as well as in `packages/core/src/features.manifest.json`.

## 0.1.0 — step 1: freeze the contract (TypeScript reference)

- `tsc` is clean and part of `npm test`; added a 27-test suite (`node:test`) and golden HTML/PDF fixtures in `packages/core/test/golden`.
- Fixed: detail and group sorting compared numbers as strings; now type-aware (`compareValues`).
- Fixed: subreports were scaled in PDF geometry but not fonts, producing overlapping text, and HTML scaled everything. Subreports now render 1:1 in an item-width box in every renderer.
- Fixed: PDF line items read `border.width` from a union type incorrectly; chart series lookup typing; `data.ts` import extension.
- Fixed: sample barcode value `RDNX-2026-Q1` was an unquoted expression (rendered `NaN`).
- Added: injectable clock (`RenderOptions.now`) so `Today()`/`Now()` are reproducible.
- Added: feature manifest, `Entitlements`, `featuresUsedBy`, `assertLicensed`; `layout()` accepts `entitlements`. All current features are tier `community`; suggested Pro/Enterprise features are listed as `planned`.
