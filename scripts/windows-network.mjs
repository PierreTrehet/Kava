// Exercise the real Windows selector, without starting sharing or logging addresses.
import assert from 'node:assert/strict';
import { startLab } from './windows-lab.mjs';

const lab = await startLab();
try {
  const page = await lab.start();
  await page
    .locator('aside nav')
    .first()
    .getByLabel('Réglages', { exact: true })
    .click();
  await page
    .locator('main')
    .getByRole('button', { name: 'Mes appareils', exact: true })
    .click();
  const panel = page.locator('.nearby-panel').first();
  const status = () =>
    page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('nearby_status', { network: true })
    );
  const initial = await status();
  assert.equal(initial.live, null);
  const adapters = initial.interfaces;
  assert.ok(Array.isArray(adapters));
  assert.equal(
    new Set(adapters.map((item) => item.address)).size,
    adapters.length
  );
  const select = panel.locator('.nearby-address select');
  if (adapters.length) {
    const selected = await select.inputValue();
    assert.ok(
      selected === adapters[0].address,
      'Expected the highest-ranked LAN'
    );
    const kinds = adapters.map((item) => item.kind);
    if (kinds.some((kind) => kind === 'ethernet' || kind === 'wifi'))
      assert.ok(['wifi', 'ethernet'].includes(kinds[0]));
    if (process.env.KAVA_EXPECTED_LAN)
      assert.ok(
        selected === process.env.KAVA_EXPECTED_LAN,
        'Unexpected default LAN'
      );
    for (const { address, kind } of adapters) {
      await select.selectOption(address);
      const option = await select.locator('option:checked').innerText();
      assert.ok(option.includes(address));
      if (kind === 'wifi') assert.ok(/wi[-‑]?fi/i.test(option));
      if (kind === 'ethernet') assert.ok(/ethernet/i.test(option));
      if (kind === 'virtual') {
        assert.ok(/virtuel/i.test(option));
        await panel.locator('.nearby-address .nearby-warning').waitFor();
      } else {
        assert.equal(
          await panel.locator('.nearby-address .nearby-warning').count(),
          0
        );
      }
      await panel
        .getByRole('button', { name: 'Actualiser les adresses' })
        .click();
      assert.ok((await select.inputValue()) === address);
    }
  } else {
    await panel.getByText(/Aucune adresse privée/).waitFor();
    assert.ok(!process.env.KAVA_EXPECTED_LAN);
  }
  assert.equal((await status()).live, null);
  console.log(
    'Network selector OK, choices:',
    adapters.length,
    'no sharing started'
  );
} finally {
  await lab.dispose();
}
