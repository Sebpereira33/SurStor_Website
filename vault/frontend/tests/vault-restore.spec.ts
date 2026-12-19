import { readFile, writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { decryptArtifact, parseEncryptedArtifact, parseKeyEnvelope, prepareRecovery, recoveryCredentials } from '../src/vault-crypto';

test('restored storage preserves both records and offline recovery can decrypt the original evidence', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const state = JSON.parse(await readFile('.cache/vault-browser-state.json', 'utf8')) as { username: string; password: string; recoveryCode: string; firstId: string; secondId: string; first: string; second: string };
  await page.goto('./');
  await page.getByLabel('Email or username', { exact: true }).fill(state.username);
  await page.getByLabel('Password', { exact: true }).fill(state.password);
  await page.getByRole('button', { name: 'Unlock vault', exact: true }).click();
  await expect(page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 90_000 });
  await expect(page.getByTestId('artifact-row')).toHaveCount(2);
  for (const [id, content] of [[state.firstId, state.first], [state.secondId, state.second]]) {
    await page.getByRole('button', { name: `View artifact ${id}`, exact: true }).click();
    await expect(page.getByTestId('artifact-content')).toHaveText(content);
    await page.getByRole('button', { name: 'Verify integrity', exact: true }).click();
    await expect(page.getByText('Integrity verified', { exact: true })).toBeVisible();
    await expect(page.getByText('Client content authentication', { exact: true })).toBeVisible();
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: testInfo.outputPath('restored-vault-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: testInfo.outputPath('restored-vault-mobile.png'), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  const evidencePending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export encrypted session', exact: true }).click();
  const evidenceFile = await evidencePending;
  const evidenceText = await readFile((await evidenceFile.path())!, 'utf8');
  const evidence = JSON.parse(evidenceText) as { sessionId: string; artifacts: { cell1: { content: string } }[] };
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  const backupPending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download encrypted key backup', exact: true }).click();
  const backupFile = await backupPending;
  const backupText = await readFile((await backupFile.path())!, 'utf8');
  const backup = JSON.parse(backupText) as { format: string; keyEnvelope: unknown };
  expect(backup.format).toBe('surstor-vault-key-backup/1');
  const envelope = parseKeyEnvelope(backup.keyEnvelope);
  // All remaining cryptography runs in this test process, without HTTP or the server master key.
  const recovery = await recoveryCredentials(state.recoveryCode, envelope.vaultId);
  const recovered = await prepareRecovery('a temporary offline verification passphrase', envelope, recovery.wrappingKey);
  const plaintext = await Promise.all(evidence.artifacts.map(entry => decryptArtifact(recovered.keys, parseEncryptedArtifact(entry.cell1.content), evidence.sessionId)));
  expect(plaintext.map(record => record.content).sort()).toEqual([state.first, state.second].sort());
  expect(evidenceText).not.toContain('Private cucumber'); expect(backupText).not.toContain(state.recoveryCode);
  await writeFile('.cache/vault-encrypted-key-backup.json', backupText, { mode: 0o600 });
  await writeFile('.cache/vault-encrypted-evidence.json', evidenceText, { mode: 0o600 });
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Unlock vault', exact: true })).toBeVisible();
});
