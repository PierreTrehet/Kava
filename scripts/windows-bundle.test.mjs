import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildOptions } from './windows-bundle.mjs';

test('release packaging requires a public key, only exports public material and fails closed for partial signing', () => {
  assert.equal(buildOptions({}), null);
  assert.throws(() => buildOptions({}, true));
  const secret = 'private-test-placeholder';
  const pubkey =
    'dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEQxNDk3RDFGOTcwRUM2NTIKUldSU3hnNlhIMzFKMFYzYStSZ3VtQkVyL1dKZHU3TkZaNE5OaXdKKzJSVnlVRFFxYnJ5OUlrdjcK';
  assert.throws(() => buildOptions({ KAVA_UPDATER_PUBLIC_KEY: pubkey }));
  assert.throws(() => buildOptions({ TAURI_SIGNING_PRIVATE_KEY: secret }));
  assert.throws(() =>
    buildOptions({
      KAVA_UPDATER_PUBLIC_KEY: secret,
      TAURI_SIGNING_PRIVATE_KEY: secret
    })
  );
  const config = buildOptions(
    { KAVA_UPDATER_PUBLIC_KEY: pubkey, TAURI_SIGNING_PRIVATE_KEY: secret },
    true
  );
  assert.equal(config.bundle.createUpdaterArtifacts, true);
  assert.equal(config.plugins.updater.pubkey, pubkey);
  assert.ok(!JSON.stringify(config).includes(secret));
});
