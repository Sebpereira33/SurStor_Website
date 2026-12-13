import { expect, test } from '@playwright/test';

test('browser reads and verifies the Python record after the server restarts', async ({ page }) => {
  const seed = process.env.SYNTHETIC_ID;
  if (!seed) throw new Error('Run this check through test-integration.sh');
  await page.goto('/vault/');
  await page.getByLabel('Username', { exact: true }).fill('python-' + seed.slice(0, 12));
  await page.getByLabel('Password', { exact: true }).fill('synthetic-' + seed);
  await page.getByRole('button', { name: 'Unlock vault', exact: true }).click();
  await expect(page.getByText('2 / 2,000 stored records · pilot capacity')).toBeVisible();
  await page.getByLabel('Period').selectOption('all');
  await expect(page.getByRole('row').filter({ hasText: 'agent-upload-test' })).toContainText('1,234');
  await expect(page.getByLabel('Session', { exact: true })).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: 'python-encrypted-model' });
  await expect(row).toContainText('1,234');
  await expect(row).toContainText('0.123456 USD');
  await row.getByRole('button', { name: 'View event' }).click();
  await page.getByRole('button', { name: 'Verify stored evidence' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Content authentication and stored evidence verified' })).toBeVisible();
});
