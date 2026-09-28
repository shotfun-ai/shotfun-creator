# ShotFun Core Sync Record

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
- Use this project's name in artifact provenance and errors. Preserve drama/redraw production guards without claiming their wrappers are bundled.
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
