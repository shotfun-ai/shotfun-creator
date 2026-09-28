import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../../scripts/cli/audio-generate.js', import.meta.url));

function dryRun(args) {
  const result = spawnSync(process.execPath, [cli, '--project-code', 'demo', '--dry-run', ...args], {
    encoding: 'utf8',
    env: { ...process.env, SHOTFUN_REGION: 'CN' },
  });
  assert.equal(result.status, 0, result.stdout || result.stderr);
  return JSON.parse(result.stdout);
}

describe('audio generation CLI', () => {
  it('defaults to Seed Audio without requiring a voice selector', () => {
    const result = dryRun(['--text', 'Hello']);
    assert.equal(result.request.taskCode, 'agent_seed_audio_cn');
    assert.equal(result.request.inputParams.durationSeconds, 5);
    assert.match(result.request.inputParams.prompt, /Hello/);
  });

  it('supports both Seed Audio selectors and reference URL flags', () => {
    for (const selector of [['--kind', 'seed_audio'], ['--model', 'seed_audio']]) {
      for (const referenceFlag of ['--voice-url', '--audio-url']) {
        const result = dryRun([...selector, '--text', 'Hello', referenceFlag, 'https://example.com/ref.wav', '--duration-seconds', '10']);
        assert.equal(result.request.taskCode, 'agent_seed_audio_cn');
        assert.equal(result.request.inputParams.durationSeconds, 10);
        assert.deepEqual(result.request.inputParams.audioUrls, ['https://example.com/ref.wav']);
      }
    }
  });

  it('retains explicitly selected catalog TTS and clone-direct services', () => {
    assert.equal(dryRun(['--kind', 'single', '--voice-name', 'Narrator', '--text', 'Hello']).request.taskCode, 'agent_tts_minimax');
    const clone = dryRun(['--kind', 'clone-direct', '--model', 'cosyvoice-v3-flash', '--voice-url', 'https://example.com/ref.wav', '--text', 'Hello']);
    assert.equal(clone.request.taskCode, 'agent_voice_clone_generate');
    assert.equal(clone.request.inputParams.model, 'cosyvoice-v3-flash');
  });
});
