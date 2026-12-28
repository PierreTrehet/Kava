import test from 'node:test';
import assert from 'node:assert/strict';
import { disposeOutput, setOutput } from '../src/lib/htmlLevels.ts';

function audio(state = 'running') {
  const ctx = {
    state,
    currentTime: 0,
    destination: {},
    createGain() {
      return (this.stage = { gain: { value: 1 }, connect() {} });
    },
    createWaveShaper() {
      return (this.ceiling = { curve: null, connect() {} });
    },
    createMediaElementSource() {
      assert.ok(!this.source);
      return (this.source = { connect() {}, disconnect() {} });
    },
    resume() {
      return Promise.resolve();
    },
    close() {
      this.state = 'closed';
      return Promise.resolve();
    }
  };
  return ctx;
}

test('an active local output balances measured samples, caps peaks and releases its graph', () => {
  const ctx = audio();
  const media = { volume: 0.8, paused: false };
  const install = () => ctx;
  setOutput(media, 0.8, 8, 1, install);
  const out1 = 10 ** (-29 / 20) * ctx.stage.gain.value;
  assert.ok(
    ctx.ceiling.curve.at(-1) <= 0.981 && ctx.ceiling.curve[0] >= -0.981
  );
  assert.equal(media.volume, 0.8);
  setOutput(media, 0.8, -8, 1, install);
  const out2 = 10 ** (-13 / 20) * ctx.stage.gain.value;
  assert.ok(Math.abs(out1 - out2) < 0.0001);
  assert.equal(ctx.ceiling.curve, null);
  setOutput(media, 0.5, 0, 0.25, install);
  assert.equal(media.volume, 0.5);
  assert.equal(ctx.stage.gain.value, 0.25);
  setOutput(media, 0.5, 0, 1, install);
  assert.equal(ctx.stage.gain.value, 1);
  disposeOutput(media);
  assert.equal(ctx.state, 'closed');
});

test('disabled or blocked output preserves direct playback without a muted graph', () => {
  const ctx = audio('suspended');
  const media = { volume: 1, paused: false };
  setOutput(media, 0.5, 0, 1, () => assert.fail('No context needed'));
  assert.equal(media.volume, 0.5);
  setOutput(media, 0.5, -6, 1, () =>
    assert.fail('No context needed for attenuation')
  );
  assert.ok(media.volume > 0.25 && media.volume < 0.26);
  setOutput(media, 0.5, 6, 1, () => ctx);
  assert.equal(ctx.state, 'closed');
  assert.ok(!ctx.source);
  assert.ok(media.volume > 0.99 && media.volume < 1);
  setOutput(media, 0.5, 6, 0.5, () => assert.fail('Suspended context retried'));
  assert.ok(media.volume > 0.49 && media.volume < 0.5);
  disposeOutput(media);
  setOutput(media, 0.5, 6, 0.5, () => {
    throw new Error('Unavailable');
  });
  assert.ok(media.volume > 0.49 && media.volume < 0.5);
  disposeOutput(media);
});
