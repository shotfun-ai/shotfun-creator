# ShotFun Core Sync Record

## Video Generation Update: 2026-10-29

- Source repository commit: `178b0a325e96687c21d8f7c6fc10965db0ce3587` (clean source skill directory).
- Source video registry version: `2026.10.23.1`.
- Copied the video generation service, video CLI contract, input builder, API asset-reference extraction, result adapter, reference-asset helpers, catalog renderer, and single-shot workflow from the source. Unchanged CLI/input-builder files already match byte for byte.
- Video registry definitions and the image-to-video schema match the source, including all 11 models, regional task codes, pricing, limits, asset pipelines, canonical `assetId://` submission, and Mini Discount reference-video rejection.
- Copied SD2.5 input-video surcharge calculations into the shared cost estimator while retaining duration-based audio pricing. Updated video documentation, the current price table, and relevant tests.
- Synced 30-second grouping limits for both Wanx models and retained the source's historical grouping compatibility rules.
- Image models/defaults, Seed Audio defaults and confirmed price, standalone credentials/region handling, removed project-configuration features, and unrelated business workflows remain local policies outside this video-only sync.
- Source drama/redraw wrapper guards are preserved exactly. Their business wrappers are not bundled here.

## Initial Core Import: 2026-09-28

- Synced on: 2026-09-28.
- Source: `shotfun-claw-client/agent-skills/shotfun-core`.
- Source repository commit: `7ab5adecee902aa2c4eebd6aeee865a09ba42c05` (clean source directory).
- Registry version: `2026.08.24.1`.
- Local policy update: `2026.09.28.1`, using Seed Audio by default for audio and reference-audio generation; maintainer-confirmed pricing is 5 credits/second (CNY 0.02/second).

## Included

Source core and media modules, retained atomic API services, their artifact contracts, the vendored JSON repair dependency and license, and the voice catalog. Stable CLIs cover image/video/audio generation, video processing/analysis, ASR, account balance, assets, batching, artifact saving, generic tasks, workflows, and local segment-to-SRT conversion.

The single-shot workflow is updated for the new service contracts. The video-subtitle workflow and its tests are added. The structured video-understanding prompt is bundled locally.

## Standalone Adaptations

- Replace the source's external `.internal/lib/member-region.cjs` dependency with local CN/EN configuration; keep strict account-region validation for host-managed sessions.
- Resolve the structured video-analysis prompt inside this repository, not a sibling business skill.
- Use this project's name in artifact provenance. Video-service wrapper errors now match the source exactly; the corresponding drama/redraw wrappers are not bundled.
- Retain the existing news-broadcast workflow; omit CLI flags for source-only HyperFrames catalog features.
- Replace real media URLs in imported tests with example URLs; refresh stale default-model assertions.
- Refresh the generated model catalog and current credit-price snapshot. Preserve the original Numbers pricing table as explicitly historical.

## Excluded

Historical production scripts, project-specific content/assets, desktop credential wrappers, business skill implementations, and source-only news-broadcast changes. The previously removed platform-specific download CLI is not restored. These are not required for the reusable atomic API services.

## Verification

```bash
npm --prefix scripts test
node scripts/core/dump-model-catalog.js
git diff --check
```

Before the next sync, compare source revisions and preserve these adaptations. Include only the retained capabilities listed above rather than copying source directories wholesale. Run all tests and CLI dry runs, verify local imports, review fixtures for private media/credentials, and refresh pricing units with the registry. Mocked tests and dry runs do not establish live API availability or billing accuracy.
