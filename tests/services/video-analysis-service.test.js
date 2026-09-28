import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  DEFAULT_VIDEO_UNDERSTANDING_PROMPT_PATH,
  VIDEO_UNDERSTANDING_SCHEMA_VERSION,
  analyzeVideo,
} from '../../scripts/services/video-analysis-service.js';

describe('video analysis service', () => {
  it('loads the bundled structured prompt without a sibling skill dependency', async () => {
    const result = await analyzeVideo({
      projectCode: 'demo',
      videoUrls: ['https://example.com/a.mp4'],
      promptFile: DEFAULT_VIDEO_UNDERSTANDING_PROMPT_PATH,
      dryRun: true,
    });
    assert.match(result.request.inputParams.prompt, /video_understanding\.v2/);
    assert.equal(result.promptSource, 'file');
    assert.match(result.promptFile, /references\/prompts\/video_understanding\.v2\.prompt\.md$/);
  });
  it('builds the default video analysis request with the backend prompt string', async () => {
    const result = await analyzeVideo({
      projectCode: 'demo',
      taskCode: 'video_analyze_cn',
      videoUrls: ['https://example.com/a.mp4'],
      dryRun: true,
    });

    assert.deepEqual(result.request, {
      projectCode: 'demo',
      taskCode: 'video_analyze_cn',
      inputParams: {
        prompt: result.request.inputParams.prompt,
        videoUrls: ['https://example.com/a.mp4'],
      },
    });
    assert.equal(result.request.inputParams.prompt, '分析视频');
    assert.equal(result.category, 'video-analysis');
    assert.equal(result.model, 'gemini-3.5-flash');
    assert.equal(result.schemaVersion, VIDEO_UNDERSTANDING_SCHEMA_VERSION);
    assert.equal(result.promptVersion, 'backend.default');
    assert.equal(result.promptSource, 'backend');
    assert.equal(result.promptFile, undefined);
    assert.match(result.promptHash, /^[a-f0-9]{64}$/);
  });

  it('passes custom prompt and input overrides', async () => {
    const result = await analyzeVideo({
      projectCode: 'demo',
      prompt: '总结视频中的人物动作',
      videoUrls: ['https://example.com/a.mp4'],
      input: {
        extra: 'keep',
      },
      dryRun: true,
    });

    assert.deepEqual(result.request.inputParams, {
      prompt: '总结视频中的人物动作',
      videoUrls: ['https://example.com/a.mp4'],
      extra: 'keep',
    });
    assert.equal(result.promptVersion, 'custom.inline');
    assert.equal(result.promptSource, 'inline');
    assert.match(result.promptHash, /^[a-f0-9]{64}$/);
  });

  it('reads a custom prompt file when provided', async () => {
    const result = await analyzeVideo(
      {
        projectCode: 'demo',
        promptFile: '/tmp/custom-video-prompt.md',
        videoUrls: ['https://example.com/a.mp4'],
        dryRun: true,
      },
      {
        readPromptFile: async (filePath, encoding) => {
          assert.equal(filePath, '/tmp/custom-video-prompt.md');
          assert.equal(encoding, 'utf8');
          return 'custom file prompt';
        },
      },
    );

    assert.match(result.request.inputParams.prompt, /^custom file prompt\n\n## Runtime Context/);
    assert.equal(result.promptVersion, 'custom.file');
    assert.equal(result.promptSource, 'file');
    assert.equal(result.promptFile, '/tmp/custom-video-prompt.md');
  });

  it('requires exactly one video URL', async () => {
    await assert.rejects(
      () =>
        analyzeVideo({
          projectCode: 'demo',
          dryRun: true,
        }),
      /requires exactly one --video-url/,
    );

    await assert.rejects(
      () =>
        analyzeVideo({
          projectCode: 'demo',
          videoUrls: ['https://example.com/a.mp4', 'https://example.com/b.mp4'],
          dryRun: true,
        }),
      /requires exactly one --video-url/,
    );
  });

  it('creates and uploads a 480p proxy for local video files', async () => {
    const calls = [];
    const client = {
      async createTaskAndWait(request) {
        calls.push(request);
        return {
          taskNo: 'video-analysis-proxy-1',
          status: 'SUCCESS',
          resultData: {
            success: true,
            rawResponse: {
              analysisText: '{"schemaVersion":"video_understanding.v2"}',
            },
          },
        };
      },
    };

    const result = await analyzeVideo(
      {
        projectCode: 'demo',
        videoFile: '/project/原片/EP01/source.mp4',
        episodeId: 'EP01',
        analysisUnitId: 'EP01_FULL',
        sourceFileId: '原片/EP01/source.mp4',
        uploadPath: 'redraw/video-analysis/EP01',
        wait: true,
      },
      {
        client,
        generateAnalysisProxy: async (options) => {
          assert.equal(options.videoFile, '/project/原片/EP01/source.mp4');
          assert.equal(options.analysisUnitId, 'EP01_FULL');
          return {
            kind: '480p_proxy',
            localPath: '/project/.shotfun/source_proxy/EP01/EP01_FULL_480p_analysis_proxy.mp4',
            derivedFrom: '/project/原片/EP01/source.mp4',
          };
        },
        uploadFiles: async (_client, files, uploadPath) => {
          assert.deepEqual(files, ['/project/.shotfun/source_proxy/EP01/EP01_FULL_480p_analysis_proxy.mp4']);
          assert.equal(uploadPath, 'redraw/video-analysis/EP01');
          return {
            urls: ['https://example.com/EP01_FULL_480p_analysis_proxy.mp4'],
            uploads: [{ url: 'https://example.com/EP01_FULL_480p_analysis_proxy.mp4' }],
          };
        },
      },
    );

    assert.deepEqual(calls[0].inputParams.videoUrls, ['https://example.com/EP01_FULL_480p_analysis_proxy.mp4']);
    assert.match(calls[0].inputParams.prompt, /"episodeId": "EP01"/);
    assert.match(calls[0].inputParams.prompt, /"sourceFileId": "原片\/EP01\/source\.mp4"/);
    assert.match(calls[0].inputParams.prompt, /"analysisUnitId": "EP01_FULL"/);
    assert.equal(result.sourceFileId, '原片/EP01/source.mp4');
    assert.deepEqual(result.analysisVideo, {
      kind: '480p_proxy',
      localPath: '/project/.shotfun/source_proxy/EP01/EP01_FULL_480p_analysis_proxy.mp4',
      derivedFrom: '/project/原片/EP01/source.mp4',
      remoteUrl: 'https://example.com/EP01_FULL_480p_analysis_proxy.mp4',
      remoteUrlSource: 'shotfun-file-service',
      uploadPath: 'redraw/video-analysis/EP01',
      uploads: [{ url: 'https://example.com/EP01_FULL_480p_analysis_proxy.mp4' }],
    });
  });

  it('plans the analysis proxy for local-video dry runs', async () => {
    const result = await analyzeVideo({
      projectCode: 'demo',
      videoFile: '/project/原片/EP01/source.mp4',
      episodeId: 'EP01',
      analysisUnitId: 'EP01_FULL',
      dryRun: true,
    });

    assert.equal(result.request.inputParams.videoUrls.length, 1);
    assert.match(result.request.inputParams.videoUrls[0], /^https:\/\/<uploaded-analysis-proxy:/);
    assert.equal(result.analysisVideo.kind, '480p_proxy');
    assert.equal(result.analysisVideo.remoteUrlSource, 'shotfun-file-service');
    assert.equal(result.analysisVideo.uploadPath, 'video-analysis');
  });

  it('splits long local videos into 45-second analysis units during dry runs', async () => {
    const result = await analyzeVideo({
      projectCode: 'demo',
      taskCode: 'video_analyze_cn',
      videoFile: '/project/原片/EP01/source.mp4',
      episodeId: 'EP01',
      analysisUnitId: 'EP01',
      sourceDurationSeconds: 100,
      dryRun: true,
    });

    assert.equal(result.kind, 'split-video-analysis');
    assert.equal(result.analysisUnits.length, 3);
    assert.deepEqual(
      result.analysisUnits.map((unit) => [
        unit.partId,
        unit.startSeconds,
        unit.endSeconds,
        unit.ownerStartSeconds,
        unit.ownerEndSeconds,
      ]),
      [
        ['part-001', 0, 45, 0, 45],
        ['part-002', 43, 90, 45, 90],
        ['part-003', 88, 100, 90, 100],
      ],
    );
    assert.equal(result.request.split, true);
    assert.equal(result.request.requests.length, 3);
    assert.deepEqual(
      result.request.requests.map((request) => request.taskCode),
      ['video_analyze_cn', 'video_analyze_cn', 'video_analyze_cn'],
    );
    const prompts = result.request.requests.map((request) => request.inputParams.prompt);
    prompts.forEach((prompt) => assert.match(prompt, /^分析视频\n\n## 当前视频切片时间约束/));
    assert.deepEqual(extractAnalysisContext(prompts[1]), {
      analysisUnitId: 'EP01_part-002',
      timeBase: 'slice_local',
      sourceStartSeconds: 43,
      sourceEndSeconds: 90,
      clipDurationSeconds: 47,
      overlapBeforeSeconds: 2,
      isFinalSlice: false,
    });
    assert.match(prompts[1], /最后一个 shot 的 timeRange\.endSeconds 必须严格等于 47/);
    assert.match(prompts[2], /最后一个 shot 的 timeRange\.endSeconds 必须严格等于 12/);
    assert.equal('analysisContext' in result.request.requests[1].inputParams, false);
  });

  it('merges split video-understanding JSON parts and writes canonical outputs', async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'video-analysis-split-'));
    const outputDir = path.join(tempRoot, '原片分析', 'EP01', '视频理解');
    const calls = [];
    const client = {
      async createTaskAndWait(request) {
        calls.push(request);
        assert.match(request.inputParams.prompt, /^分析视频\n\n## 当前视频切片时间约束/);
        const partIndex = calls.length - 1;
        const ranges = [
          [0, 45],
          [0, 46],
          [0, 12],
        ];
        const [startSeconds, endSeconds] = ranges[partIndex] || ranges[0];
        return {
          taskNo: `task-${partIndex + 1}`,
          status: 'SUCCESS',
          resultData: {
            success: true,
            rawResponse: {
              analysisText: JSON.stringify({
                schemaVersion: 'video_understanding.v2',
                episodeId: 'EP01',
                sourceCharacters: [
                  {
                    sourceCharacterId: `SC00${partIndex + 1}`,
                    sourceNameOrLabel: `角色${partIndex + 1}`,
                    firstSeenTimeRange: {
                      startSeconds,
                      endSeconds,
                      durationSeconds: endSeconds - startSeconds,
                    },
                  },
                ],
                shots: [
                  {
                    sourceShotId: `EP01_S00${partIndex + 1}`,
                    timeRange: {
                      startSeconds,
                      endSeconds,
                      durationSeconds: endSeconds - startSeconds,
                    },
                    visualAction: `part ${partIndex + 1}`,
                  },
                ],
              }),
            },
          },
        };
      },
    };

    try {
      const result = await analyzeVideo(
        {
          projectCode: 'demo',
          videoFile: '/project/原片/EP01/source.mp4',
          episodeId: 'EP01',
          sourceFileId: '原片/EP01/source.mp4',
          sourceDurationSeconds: 100,
          analysisOutputDir: outputDir,
          wait: true,
        },
        {
          client,
          generateAnalysisProxy: async (options) => ({
            kind: '480p_proxy',
            localPath: `/proxy/${options.analysisUnitId}.mp4`,
            derivedFrom: options.videoFile,
            sourceStartSeconds: options.unitStartOffsetSec,
            sourceEndSeconds: options.unitEndOffsetSec,
          }),
          uploadFiles: async (_client, files) => ({
            urls: [`https://example.com/${path.basename(files[0])}`],
            uploads: [{ url: `https://example.com/${path.basename(files[0])}` }],
          }),
        },
      );

      assert.equal(calls.length, 3);
      assert.equal(result.mergedVideoUnderstanding.durationSeconds, 100);
      assert.deepEqual(
        result.mergedVideoUnderstanding.shots.map((shot) => ({
          id: shot.sourceShotId,
          startSeconds: shot.timeRange.startSeconds,
          endSeconds: shot.timeRange.endSeconds,
        })),
        [
          { id: 'EP01_S001', startSeconds: 0, endSeconds: 45 },
          { id: 'EP01_S002', startSeconds: 45, endSeconds: 89 },
          { id: 'EP01_S003', startSeconds: 89, endSeconds: 100 },
        ],
      );
      assert.equal(result.outputPaths.videoUnderstandingPath, path.join(outputDir, 'video_understanding.json'));
      const analysisUnits = JSON.parse(await readFile(path.join(outputDir, 'analysis_units.json'), 'utf8'));
      assert.equal(analysisUnits.units.length, 3);
      const merged = JSON.parse(await readFile(path.join(outputDir, 'video_understanding.json'), 'utf8'));
      assert.equal(merged.shots.length, 3);
      const part2 = JSON.parse(
        await readFile(path.join(outputDir, 'parts', 'video_understanding.part-002.json'), 'utf8'),
      );
      assert.equal(part2.shots[0].sourceShotId, 'EP01_S002');
      assert.deepEqual(part2.unitTimeRange, {
        unitStartOffsetSec: 43,
        unitEndOffsetSec: 90,
        sourceStartSeconds: 43,
        sourceEndSeconds: 90,
      });
      assert.equal(part2.shots[0].timeRange.startSeconds, 43);
      assert.equal(part2.shots[0].timeRange.endSeconds, 89);
      assert.equal(result.mergedVideoUnderstanding.sourceCharacters[1].firstSeenTimeRange.startSeconds, 43);
      assert.equal(result.mergedVideoUnderstanding.sourceCharacters[1].firstSeenTimeRange.endSeconds, 89);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('clips boundary-crossing overlap shots into the owner range without creating a timeline gap', async () => {
    let callIndex = 0;
    const client = {
      async createTaskAndWait(request) {
        assert.match(request.inputParams.prompt, /^分析视频\n\n## 当前视频切片时间约束/);
        const partIndex = callIndex++;
        const shots =
          partIndex === 1
            ? [
                {
                  sourceShotId: 'EP01_P2_OVERLAP_ONLY',
                  timeRange: {
                    startSeconds: 0,
                    endSeconds: 0.8,
                    durationSeconds: 0.8,
                  },
                },
                {
                  sourceShotId: 'EP01_P2_BOUNDARY',
                  timeRange: {
                    startSeconds: 0.8,
                    endSeconds: 2.8,
                    durationSeconds: 2,
                  },
                },
                {
                  sourceShotId: 'EP01_P2_OWNED',
                  timeRange: {
                    startSeconds: 2.8,
                    endSeconds: 7,
                    durationSeconds: 4.2,
                  },
                },
              ]
            : [
                {
                  sourceShotId: 'EP01_P1',
                  timeRange: {
                    startSeconds: 0,
                    endSeconds: 45,
                    durationSeconds: 45,
                  },
                },
              ];
        return {
          taskNo: `task-${partIndex + 1}`,
          status: 'SUCCESS',
          resultData: {
            success: true,
            rawResponse: {
              analysisText: JSON.stringify({
                schemaVersion: 'video_understanding.v2',
                episodeId: 'EP01',
                shots,
              }),
            },
          },
        };
      },
    };

    const result = await analyzeVideo(
      {
        projectCode: 'demo',
        videoFile: '/project/原片/EP01/source.mp4',
        episodeId: 'EP01',
        sourceDurationSeconds: 50,
        wait: true,
      },
      {
        client,
        generateAnalysisProxy: async (options) => ({
          localPath: `/proxy/${options.analysisUnitId}.mp4`,
          sourceStartSeconds: options.unitStartOffsetSec,
          sourceEndSeconds: options.unitEndOffsetSec,
        }),
        uploadFiles: async (_client, files) => ({
          urls: [`https://example.com/${path.basename(files[0])}`],
        }),
      },
    );

    assert.deepEqual(
      result.mergedVideoUnderstanding.shots.map((shot) => ({
        id: shot.sourceShotId,
        startSeconds: shot.timeRange.startSeconds,
        endSeconds: shot.timeRange.endSeconds,
        durationSeconds: shot.timeRange.durationSeconds,
      })),
      [
        { id: 'EP01_P1', startSeconds: 0, endSeconds: 45, durationSeconds: 45 },
        {
          id: 'EP01_P2_BOUNDARY',
          startSeconds: 45,
          endSeconds: 45.8,
          durationSeconds: 0.8,
        },
        {
          id: 'EP01_P2_OWNED',
          startSeconds: 45.8,
          endSeconds: 50,
          durationSeconds: 4.2,
        },
      ],
    );
  });

  it('validates every split part through the caller hook before merging', async () => {
    const seenParts = [];
    let callIndex = 0;
    const client = {
      async createTaskAndWait(request) {
        assert.match(request.inputParams.prompt, /^分析视频\n\n## 当前视频切片时间约束/);
        const partIndex = callIndex++;
        const isFirst = partIndex === 0;
        const fencedAnalysisText = [
          '```json',
          JSON.stringify({
            shots: [
              {
                timeRange: { startSeconds: 0, endSeconds: 18.393 },
              },
            ],
          }),
          '```',
        ].join('\n');
        return {
          taskNo: `task-${partIndex + 1}`,
          status: 'SUCCESS',
          resultData: {
            success: true,
            rawResponse: {
              analysisText: isFirst
                ? '{"shots":[{"timeRange":{"startSeconds":0 "endSeconds":45}}]}'
                : `"analysisText": ${JSON.stringify(fencedAnalysisText)}`,
            },
          },
        };
      },
    };

    const result = await analyzeVideo(
      {
        projectCode: 'demo',
        videoFile: '/project/原片/EP01/source.mp4',
        episodeId: 'EP01',
        sourceDurationSeconds: 61.393,
        wait: true,
      },
      {
        client,
        generateAnalysisProxy: async (options) => ({
          localPath: `/proxy/${options.analysisUnitId}.mp4`,
          sourceStartSeconds: options.unitStartOffsetSec,
          sourceEndSeconds: options.unitEndOffsetSec,
        }),
        uploadFiles: async (_client, files) => ({
          urls: [`https://example.com/${path.basename(files[0])}`],
        }),
        parseVideoUnderstandingPart: async ({ rawText, unit }) => {
          seenParts.push({ rawText, unit });
          return {
            payload: {
              shots: [
                {
                  timeRange: {
                    startSeconds: 0,
                    endSeconds: unit.durationSeconds,
                  },
                },
              ],
            },
            jsonRecovery: {
              status: unit.partId === 'part-001' ? 'repaired' : 'strict',
            },
          };
        },
      },
    );

    assert.equal(seenParts.length, 2);
    assert.match(seenParts.find(({ unit }) => unit.partId === 'part-001').rawText, /0 "endSeconds"/);
    assert.match(seenParts.find(({ unit }) => unit.partId === 'part-002').rawText, /^```json\n/);
    assert.equal(result.partResults[0].jsonRecovery.status, 'repaired');
    assert.equal(result.mergedVideoUnderstanding.shots.length, 2);
    assert.deepEqual(
      result.mergedVideoUnderstanding.shots.map((shot) => [shot.timeRange.startSeconds, shot.timeRange.endSeconds]),
      [
        [0, 45],
        [45, 61.393],
      ],
    );
  });

  it('rejects mixing remote URLs and local video files', async () => {
    await assert.rejects(
      () =>
        analyzeVideo({
          projectCode: 'demo',
          videoUrls: ['https://example.com/a.mp4'],
          videoFile: '/tmp/a.mp4',
          dryRun: true,
        }),
      /not both/,
    );
  });

  it('adapts rawResponse.analysisText from completed tasks', async () => {
    const calls = [];
    const client = {
      async createTaskAndWait(request) {
        calls.push(request);
        return {
          taskNo: 'video-analysis-1',
          status: 'SUCCESS',
          resultData: {
            success: true,
            consumeAmount: '53',
            rawResponse: {
              analysisText: '视频展示了一个人物在室内介绍产品。',
            },
          },
        };
      },
    };

    const result = await analyzeVideo(
      {
        projectCode: 'demo',
        videoUrls: ['https://example.com/a.mp4'],
        wait: true,
      },
      { client },
    );

    assert.equal(calls[0].taskCode, 'agent_video_analyze');
    assert.equal(result.result.type, 'text');
    assert.equal(result.result.content, '视频展示了一个人物在室内介绍产品。');
    assert.deepEqual(result.result.usage, { consumeAmount: '53' });
    assert.deepEqual(result.textArtifacts, [{ name: 'analysisText', text: '视频展示了一个人物在室内介绍产品。' }]);
  });
  it('supports parts-only output and reuses completed analysis parts without changing the default merge path', async () => {
    const outputDir = await mkdtemp(path.join(os.tmpdir(), 'video-analysis-parts-only-'));
    let remoteCalls = 0;
    try {
      const result = await analyzeVideo(
        {
          projectCode: 'demo',
          videoFile: '/project/source.mp4',
          episodeId: 'EP01',
          sourceDurationSeconds: 50,
          analysisOutputDir: outputDir,
          wait: true,
        },
        {
          partsOnly: true,
          loadCompletedAnalysisPart: async (unit) =>
            unit.partId === 'part-001'
              ? {
                  taskNo: 'existing-part-1',
                  videoUnderstanding: {
                    episodeId: 'EP01',
                    shots: [
                      {
                        sourceShotId: 'EP01_S001',
                        timeRange: { startSeconds: 0, endSeconds: 45 },
                      },
                    ],
                  },
                }
              : undefined,
          client: {
            async createTaskAndWait() {
              remoteCalls += 1;
              return {
                taskNo: 'new-part-2',
                status: 'SUCCESS',
                resultData: {
                  success: true,
                  rawResponse: {
                    analysisText: JSON.stringify({
                      episodeId: 'EP01',
                      shots: [
                        {
                          sourceShotId: 'EP01_S002',
                          timeRange: { startSeconds: 0, endSeconds: 7 },
                        },
                      ],
                    }),
                  },
                },
              };
            },
          },
          generateAnalysisProxy: async (options) => ({
            localPath: `/proxy/${options.analysisUnitId}.mp4`,
            sourceStartSeconds: options.unitStartOffsetSec,
            sourceEndSeconds: options.unitEndOffsetSec,
          }),
          uploadFiles: async (_client, files) => ({
            urls: [`https://example.com/${path.basename(files[0])}`],
          }),
        },
      );

      assert.equal(remoteCalls, 1);
      assert.equal(result.partResults[0].reused, true);
      assert.equal(result.mergedVideoUnderstanding, undefined);
      await assert.rejects(
        () => readFile(path.join(outputDir, 'video_understanding.json'), 'utf8'),
        /ENOENT/,
      );
      assert.equal(
        JSON.parse(
          await readFile(
            path.join(outputDir, 'parts', 'video_understanding.part-002.json'),
            'utf8',
          ),
        ).shots[0].timeRange.startSeconds,
        43,
      );
    } finally {
      await rm(outputDir, { recursive: true, force: true });
    }
  });

  it('materializes one analysis part for a short video in parts-only mode', async () => {
    const outputDir = await mkdtemp(
      path.join(os.tmpdir(), 'video-analysis-short-parts-only-'),
    );
    let remoteCalls = 0;
    try {
      const result = await analyzeVideo(
        {
          projectCode: 'demo',
          videoFile: '/project/source.mp4',
          episodeId: 'EP01',
          sourceDurationSeconds: 30,
          analysisOutputDir: outputDir,
          wait: true,
        },
        {
          partsOnly: true,
          client: {
            async createTaskAndWait() {
              remoteCalls += 1;
              return {
                taskNo: 'short-part-1',
                status: 'SUCCESS',
                resultData: {
                  success: true,
                  rawResponse: {
                    analysisText: JSON.stringify({
                      episodeId: 'EP01',
                      durationSeconds: 30,
                      shots: [
                        {
                          sourceShotId: 'EP01_S001',
                          timeRange: { startSeconds: 0, endSeconds: 30 },
                        },
                      ],
                    }),
                  },
                },
              };
            },
          },
          generateAnalysisProxy: async (options) => ({
            localPath: `/proxy/${options.analysisUnitId}.mp4`,
            sourceStartSeconds: options.unitStartOffsetSec,
            sourceEndSeconds: options.unitEndOffsetSec,
          }),
          uploadFiles: async (_client, files) => ({
            urls: [`https://example.com/${path.basename(files[0])}`],
          }),
        },
      );

      assert.equal(remoteCalls, 1);
      assert.equal(result.kind, 'split-video-analysis');
      assert.equal(result.partResults.length, 1);
      assert.equal(result.partResults[0].partId, 'part-001');
      assert.equal(result.mergedVideoUnderstanding, undefined);
      const manifest = JSON.parse(
        await readFile(path.join(outputDir, 'analysis_units.json'), 'utf8'),
      );
      assert.equal(manifest.units.length, 1);
      assert.equal(manifest.units[0].partId, 'part-001');
      const part = JSON.parse(
        await readFile(
          path.join(outputDir, 'parts', 'video_understanding.part-001.json'),
          'utf8',
        ),
      );
      assert.equal(part.shots[0].sourceShotId, 'EP01_S001');
      await assert.rejects(
        () => readFile(path.join(outputDir, 'video_understanding.json'), 'utf8'),
        /ENOENT/,
      );
    } finally {
      await rm(outputDir, { recursive: true, force: true });
    }
  });

  it('stops scheduling new parts after insufficient balance and retains submitted task numbers', async () => {
    let createCount = 0;
    const submitted = [];
    const client = {
      async createTask() {
        createCount += 1;
        if (createCount === 2) {
          const error = new Error('balance not enough');
          error.details = { code: 402, msg: 'balance not enough' };
          throw error;
        }
        return { taskNo: `task-${createCount}`, status: 'PENDING' };
      },
      async waitForTask(taskNo) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return {
          taskNo,
          status: 'SUCCESS',
          resultData: {
            success: true,
            rawResponse: {
              analysisText: JSON.stringify({
                schemaVersion: 'video_understanding.v2',
                episodeId: 'EP01',
                shots: [
                  {
                    sourceShotId: 'EP01_S001',
                    timeRange: {
                      startSeconds: 0,
                      endSeconds: 10,
                      durationSeconds: 10,
                    },
                  },
                ],
              }),
            },
          },
        };
      },
    };

    await assert.rejects(
      () =>
        analyzeVideo(
          {
            projectCode: 'demo',
            videoFile: '/project/source.mp4',
            episodeId: 'EP01',
            sourceDurationSeconds: 200,
            analysisConcurrency: 2,
            wait: true,
          },
          {
            client,
            onTaskSubmitted: async ({ partId, taskNo }) => {
              submitted.push([partId, taskNo]);
            },
            generateAnalysisProxy: async (options) => ({
              localPath: `/proxy/${options.analysisUnitId}.mp4`,
              sourceStartSeconds: options.unitStartOffsetSec,
              sourceEndSeconds: options.unitEndOffsetSec,
            }),
            uploadFiles: async (_client, files) => ({
              urls: [`https://example.com/${path.basename(files[0])}`],
            }),
          },
        ),
      (error) => {
        assert.equal(error.details.failureCode, 'insufficient_balance');
        assert.deepEqual(error.details.taskNos, ['task-1']);
        assert.equal(error.details.partResults.filter((part) => part.status === 'skipped').length, 3);
        return true;
      },
    );

    assert.equal(createCount, 2);
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0][1], 'task-1');
  });
});

function extractAnalysisContext(prompt) {
  const fenced = String(prompt).match(/```json\s*([\s\S]*?)```/i);
  assert.ok(fenced, 'slice prompt must include a JSON runtime context');
  return JSON.parse(fenced[1]).analysisContext;
}
