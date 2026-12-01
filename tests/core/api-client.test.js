// 覆盖 OpenAPI 客户端的响应解包、状态提取、URL/Asset 提取和重试边界。
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ShotFunOpenApiClient,
  ShotFunOpenApiError,
  extractAssetRefs,
  extractGroupId,
  extractResultUrls,
  extractStatus,
  extractTaskNo,
  fetchTaskResultFile,
} from '../../scripts/core/api-client.js';

const originalFetch = globalThis.fetch;
const originalApiKey = process.env.SHOTFUN_API_KEY;
const originalBaseUrl = process.env.SHOTFUN_BASE_URL;

describe('ShotFunOpenApiClient', () => {
  beforeEach(() => {
    process.env.SHOTFUN_API_KEY = 'test-key';
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    restoreEnv('SHOTFUN_API_KEY', originalApiKey);
    restoreEnv('SHOTFUN_BASE_URL', originalBaseUrl);
  });

  it('creates ShotFun tasks with X-Api-Key and OpenAPI V1 payload', async () => {
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return jsonResponse({
        code: 200,
        msg: '操作成功',
        data: {
          taskNo: 'task-001',
          status: 'pending',
        },
      });
    };

    const client = new ShotFunOpenApiClient({ apiKey: 'sf_test' });
    const result = await client.createTask({
      projectCode: 'demo-project',
      taskCode: 'sd_reference',
      inputParams: { prompt: 'hello', imageUrls: [] },
    });

    assert.equal(calls[0].url, 'https://open.shotfun.cn/open-api/v1/task/create');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.headers['X-Api-Key'], 'sf_test');
    assert.equal(calls[0].init.headers.Authorization, undefined);
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      projectCode: 'demo-project',
      taskCode: 'sd_reference',
      inputParams: { prompt: 'hello', imageUrls: [] },
    });
    assert.equal(result.taskNo, 'task-001');
  });

  it('queries and unwraps R responses', async () => {
    globalThis.fetch = async (url, init) => {
      assert.equal(url, 'https://open.shotfun.cn/open-api/v1/task/query/task-001');
      assert.equal(init.method, 'GET');
      return jsonResponse({
        code: 200,
        msg: '操作成功',
        data: {
          taskNo: 'task-001',
          status: 'success',
          resultData: { imageUrl: 'https://cdn.example.com/a.png' },
        },
      });
    };

    const client = new ShotFunOpenApiClient({ apiKey: 'sf_test' });
    const result = await client.queryTask('task-001');

    assert.equal(result.taskNo, 'task-001');
    assert.equal(result.status, 'success');
    assert.deepEqual(extractResultUrls(result), ['https://cdn.example.com/a.png']);
  });

  it('retries task result queries three times after transient fetch failures', async () => {
    const originalSetTimeout = globalThis.setTimeout;
    let calls = 0;
    globalThis.setTimeout = (callback) => {
      callback();
      return undefined;
    };
    globalThis.fetch = async () => {
      calls += 1;
      if (calls <= 3) throw new TypeError('fetch failed');
      return jsonResponse({
        code: 200,
        msg: '操作成功',
        data: { taskNo: 'task-001', status: 'success' },
      });
    };

    try {
      const client = new ShotFunOpenApiClient({ apiKey: 'sf_test' });
      const result = await client.queryTask('task-001');

      assert.equal(calls, 4);
      assert.equal(result.status, 'success');
    } finally {
      globalThis.setTimeout = originalSetTimeout;
    }
  });

  it('retries task result file downloads three times after transient fetch failures', async () => {
    const originalSetTimeout = globalThis.setTimeout;
    let calls = 0;
    globalThis.setTimeout = (callback) => {
      callback();
      return undefined;
    };
    globalThis.fetch = async () => {
      calls += 1;
      if (calls <= 3) throw new TypeError('fetch failed');
      return new Response(Buffer.from('video-bytes'), {
        status: 200,
        headers: { 'content-type': 'video/mp4' },
      });
    };

    try {
      const downloaded = await fetchTaskResultFile('https://cdn.example.com/video.mp4');

      assert.equal(calls, 4);
      assert.equal(downloaded.contentType, 'video/mp4');
      assert.equal(downloaded.bytes.toString(), 'video-bytes');
    } finally {
      globalThis.setTimeout = originalSetTimeout;
    }
  });

  it('does not retry task result file downloads for a 4xx response', async () => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response('missing', { status: 404, statusText: 'Not Found' });
    };

    await assert.rejects(
      () => fetchTaskResultFile('https://cdn.example.com/missing.mp4'),
      (error) => {
        assert.equal(error.details.url, 'https://cdn.example.com/missing.mp4');
        assert.equal(error.details.status, 404);
        return true;
      },
    );
    assert.equal(calls, 1);
  });

  it('ignores SHOTFUN_BASE_URL because the OpenAPI domain is fixed', async () => {
    process.env.SHOTFUN_BASE_URL = 'https://override.example.com';
    globalThis.fetch = async (url) => {
      assert.equal(url, 'https://open.shotfun.cn/open-api/v1/task/query/task-001');
      return jsonResponse({
        code: 200,
        msg: '操作成功',
        data: { taskNo: 'task-001', status: 'success' },
      });
    };

    const client = new ShotFunOpenApiClient({ apiKey: 'sf_test' });
    await client.queryTask('task-001');
  });

  it('creates a task and waits for the final result with one API method', async () => {
    const urls = [];
    globalThis.fetch = async (url, init) => {
      urls.push(url);
      if (url.endsWith('/open-api/v1/task/create')) {
        assert.equal(init.method, 'POST');
        return jsonResponse({
          code: 200,
          msg: '操作成功',
          data: {
            taskNo: 'task-001',
            status: 'pending',
          },
        });
      }
      if (url.endsWith('/open-api/v1/task/query/task-001')) {
        assert.equal(init.method, 'GET');
        return jsonResponse({
          code: 200,
          msg: '操作成功',
          data: {
            taskNo: 'task-001',
            status: 'success',
            resultData: { resultUrl: 'https://cdn.example.com/result.mp4' },
          },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const client = new ShotFunOpenApiClient({ apiKey: 'sf_test', pollIntervalMs: 1 });
    const result = await client.createTaskAndWait({
      projectCode: 'demo-project',
      taskCode: 'sd_reference',
      inputParams: { prompt: 'hello' },
    });

    assert.deepEqual(urls, [
      'https://open.shotfun.cn/open-api/v1/task/create',
      'https://open.shotfun.cn/open-api/v1/task/query/task-001',
    ]);
    assert.equal(result.taskNo, 'task-001');
    assert.equal(result.status, 'success');
    assert.deepEqual(extractResultUrls(result), ['https://cdn.example.com/result.mp4']);
  });

  it('preserves the created task number when waiting fails after task creation', async () => {
    const client = new ShotFunOpenApiClient({ apiKey: 'sf_test' });
    client.createTask = async () => ({ taskNo: 'task-created-001', status: 'pending' });
    client.waitForTask = async () => {
      throw new ShotFunOpenApiError('polling failed', { status: 'processing' });
    };

    await assert.rejects(
      () =>
        client.createTaskAndWait({
          projectCode: 'demo-project',
          taskCode: 'sd_reference',
          inputParams: { prompt: 'hello' },
        }),
      (error) => {
        assert.equal(extractTaskNo(error.details), 'task-created-001');
        assert.equal(error.details.status, 'processing');
        return true;
      },
    );
  });

  it('uploads files using multipart form with optional path', async () => {
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return jsonResponse({
        code: 200,
        msg: '操作成功',
        data: {
          fileId: 'file_001',
          url: 'https://cdn.example.com/file.png',
        },
      });
    };

    const client = new ShotFunOpenApiClient({ apiKey: 'sf_test' });
    const result = await client.uploadFile(new URL('./api-client.test.js', import.meta.url), { path: 'tests' });

    assert.equal(calls[0].url, 'https://open.shotfun.cn/open-api/v1/file/upload');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.headers['X-Api-Key'], 'sf_test');
    assert.ok(calls[0].init.body instanceof FormData);
    assert.equal(calls[0].init.body.get('path'), 'tests');
    assert.equal(result.fileId, 'file_001');
  });

  it('extracts task numbers and statuses from ShotFun task payloads', () => {
    assert.equal(extractTaskNo({ taskNo: 'task-001' }), 'task-001');
    assert.equal(extractTaskNo({ data: { taskNo: 'task-002' } }), 'task-002');
    assert.equal(extractStatus({ data: { status: 'SUCCESS' } }), 'success');
  });

  it('extracts asset refs and group IDs from nested payloads', () => {
    const payload = {
      data: {
        resultData: {
          groupId: '42',
          assets: [{ ref: 'Asset://asset-001' }, { id: 'asset-002' }, { ref: 'assetId://canonical-003' }],
        },
      },
    };

    assert.equal(extractGroupId(payload), 42);
    assert.deepEqual(extractAssetRefs(payload), ['Asset://asset-001', 'Asset://asset-002', 'assetId://canonical-003']);

    assert.equal(
      extractGroupId({ data: { resultData: { id: 'group-reference-assets' } } }),
      'group-reference-assets',
    );
    assert.equal(extractGroupId({ data: { resultData: { assets: [{ id: 'asset-002' }] } } }), undefined);
  });
});

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function restoreEnv(name, value) {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}
