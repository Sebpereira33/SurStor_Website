import { expect, test } from '@playwright/test';

test('browser reads and verifies the Python record after the server restarts', async ({ page }) => {
  const seed = process.env.SYNTHETIC_ID;
  if (!seed) throw new Error('Run this check through test-integration.sh');
  await page.goto('/vault/');
  await page.getByLabel('Email or username', { exact: true }).fill('python-' + seed.slice(0, 12) + '@example.com');
  await page.getByLabel('Password', { exact: true }).fill('synthetic-' + seed);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByText('3 / 2,000 stored records · pilot capacity')).toBeVisible();
  await page.getByLabel('Period').selectOption('all');
  await expect(page.locator('.usage-events').getByRole('row').filter({ hasText: 'agent-upload-test' })).toContainText('1,234');
  await expect(page.locator('.usage-events').getByRole('row').filter({ hasText: 'remote-simple-test' })).toContainText('0.123456 USD');
  const sessions = page.getByRole('combobox', { name: 'Session', exact: true });
  await sessions.selectOption({ index: 1 });
  await expect(page.locator('.usage-events').getByRole('row').filter({ hasText: 'python-encrypted-model' })).toHaveCount(0);
  const upload = page.locator('.usage-events').getByRole('row').filter({ hasText: 'agent-upload-test' });
  await upload.getByRole('button', { name: 'View event' }).click();
  await page.getByRole('button', { name: 'Verify stored evidence' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Content authentication and stored evidence verified' })).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await sessions.selectOption({ index: 0 });
  const row = page.locator('.usage-events').getByRole('row').filter({ hasText: 'python-encrypted-model' });
  await expect(row).toContainText('1,234');
  await expect(row).toContainText('0.123456 USD');
  await row.getByRole('button', { name: 'View event' }).click();
  await page.getByRole('button', { name: 'Verify stored evidence' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Content authentication and stored evidence verified' })).toBeVisible();
});
