import { test, expect } from '@playwright/test';
import { checkLayout, checkProfileKeyboard, observeBrowser } from './helpers';

test.beforeEach(() => {
  expect(process.env.STUDYPOD_BASE_URL, 'Guest mutation suite is restricted to local preview').toBeUndefined();
});

test('guest dashboard: keyboard, open-source link, and missing-route recovery', async ({ page }, testInfo) => {
  const verify = await observeBrowser(page, testInfo, true);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Create notebook', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: /StudyPod on GitHub/i })).toHaveAttribute('href', 'https://github.com/SantanDon/studypod');
  await checkProfileKeyboard(page);
  await checkLayout(page);
  await page.screenshot({ path: testInfo.outputPath('guest-dashboard.png'), fullPage: true });
  await page.goto('/acceptance-missing-route');
  await expect(page.getByRole('heading', { name: '404' })).toBeVisible();
  await page.getByRole('link', { name: 'Return to Home' }).click();
  await expect(page.getByRole('button', { name: 'Create notebook', exact: true })).toBeVisible();
  await verify();
});

test('notebook title remains readable and editable at 200% on narrow screens', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Create notebook', exact: true }).click();
  await page.waitForURL(/\/notebook\//);
  await page.addStyleTag({ content: 'html { font-size: 200% !important }' });
  const title = page.getByRole('button', { name: /^Edit notebook title:/ });
  await expect(title).toBeInViewport();
  await page.evaluate(() => document.fonts.ready);
  expect(await title.locator('span').evaluate(el => el.clientWidth)).toBeGreaterThan(120);
  expect(await title.locator('span').evaluate(el => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await title.click();
  const field = page.getByRole('textbox', { name: 'Notebook title' });
  await field.fill('Oran');
  await field.press('Enter');
  await expect(title).toHaveText('Oran');
  await expect(page.getByRole('button', { name: 'Export notebook' })).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Open profile menu' })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('guest notebook persists and exposes sources, chat, studio, and honest audio recovery', async ({ page }, testInfo) => {
  const verify = await observeBrowser(page, testInfo, true);
  await page.goto('/');
  const create = page.getByRole('button', { name: 'Create notebook', exact: true });
  await create.focus();
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/notebook\/[a-zA-Z0-9-]+/);
  const notebookUrl = page.url();
  await expect(page.getByRole('heading', { name: 'Add a source to get started' })).toBeVisible();
  await expect(page.getByRole('main', { name: 'Notebook workspace' })).toBeVisible();
  const notebookHeading = page.getByRole('heading', { level: 1 });
  await expect(notebookHeading).toHaveCount(1);
  await expect(notebookHeading).toHaveAccessibleName(/\S/);
  await expect(page.getByRole('region', { name: 'Guest account' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('notebook-workspace.png'), fullPage: true });
  if (testInfo.project.name === 'mobile-390') {
    await page.getByRole('tab', { name: 'Sources', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Sources', exact: true })).toBeVisible();
    await expect(notebookHeading).toHaveCount(1);
    await expect(notebookHeading).toHaveAccessibleName(/\S/);
    await page.getByRole('tab', { name: 'Chat', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Add a source to get started' })).toBeVisible();
    await page.getByTestId('mobile-studio-tab').click();
    await expect(notebookHeading).toHaveCount(1);
    await expect(notebookHeading).toHaveAccessibleName(/\S/);
  } else {
    await expect(page.getByRole('heading', { name: 'Sources', exact: true })).toBeVisible();
  }
  await expect(page.getByRole('heading', { name: 'Studio', exact: true })).toBeVisible();
  await page.getByRole('button', { name: /^Audiobook Local beta/ }).click();
  await expect(page.getByTestId('audiobook-workspace')).toBeVisible();
  await expect(page.getByTestId('audiobook-local-beta')).toBeVisible();
    const reader = page.getByTestId('audiobook-local-beta');
    await reader.getByLabel('Choose a book file').setInputFiles({
      name: 'Garden.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Chapter One\nThe first tray is blue.\nChapter Two\nThe second tray is green.'),
    });
    const excerpt = reader.getByRole('region', { name: 'Text to narrate' });
    await expect(excerpt).toContainText('first tray');
    await expect(excerpt).not.toContainText('second tray');
    await reader.getByRole('combobox', { name: /Section 1 of 2/ }).selectOption('1');
    await expect(excerpt).toContainText('second tray');
    await expect(reader.getByRole('button', { name: 'Narrate section' })).toBeEnabled();
  for (const id of ['audiobook-add-book', 'audiobook-create-full', 'audiobook-book-upload']) {
    await expect(page.getByTestId(id)).toHaveCount(0);
  }
  await checkLayout(page);
  await page.screenshot({ path: testInfo.outputPath('audio-unavailable.png'), fullPage: true });
  await page.getByTestId('nav-home').click();
  await expect(page).toHaveURL(new URL('/', notebookUrl).href);
  await page.reload();
  await expect(page.getByText(/New Notebook [—-] /).first()).toBeVisible();
  const savedNotebook = page.getByRole('button', { name: /Open New Notebook [—-] / }).first();
  await page.screenshot({ path: testInfo.outputPath('notebook-library.png'), fullPage: true });
  await savedNotebook.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(notebookUrl);
  await expect(page.getByRole('heading', { name: 'Add a source to get started' })).toBeVisible();
  await verify();
});

test('a first-time visitor can preview and edit a sample source', async ({ page }, testInfo) => {
  const verify = await observeBrowser(page, testInfo, true);
  await page.goto('/');
  await page.getByRole('button', { name: 'Create notebook', exact: true }).click();
  await page.getByRole('button', { name: 'Add a source', exact: true }).last().click();
  await page.getByRole('button', { name: /Pasted Content/ }).click();
  const dialog = page.getByRole('dialog').last();
  await dialog.getByRole('button', { name: 'Try a sample' }).click();
  await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('School garden experiment');
  await expect(dialog.getByLabel('Content', { exact: true })).toHaveValue(/twelve bean seedlings/);
  await dialog.getByLabel('Title', { exact: true }).fill('My garden study');
  await expect(dialog.getByRole('button', { name: 'Add Copied Text', exact: true })).toBeEnabled();
  await testInfo.attach('sample-accessibility-tree', { body: await dialog.ariaSnapshot(), contentType: 'text/plain' });
  await verify();
});

test('revision planner answers and opens the exact saved passage after reload', async ({ page }, testInfo) => {
  const verify = await observeBrowser(page, testInfo, true);
  await page.goto('/');
  const sample = page.getByRole('region', { name: 'Weekly revision planner' });
  await expect(sample.getByText('What should I do on Friday?')).toBeVisible();
  await sample.getByRole('button', { name: 'Monday' }).click();
  await expect(sample.getByText('How do I pick topics?')).toBeVisible();
  await expect(sample.getByText('List three questions from your last lesson.')).toBeVisible();
  await sample.getByRole('button', { name: 'Wednesday' }).click();
  await expect(sample.getByText('When do I revisit mistakes?')).toBeVisible();
  await expect(sample.getByText('Cover the correction')).toBeVisible();
  await sample.getByRole('button', { name: 'Friday' }).click();
  await page.getByRole('button', { name: 'Try the revision planner' }).click();
  const chat = page.getByRole('textbox', { name: 'Chat message' });
  await chat.fill('What should I do on Friday?');
  await chat.press('Enter');
  const citation = page.getByRole('button', { name: 'Citation 1', exact: true });
  await expect(citation).toBeVisible();
  await expect(chat).toBeInViewport({ ratio: 1 });
  await expect(page.getByText('19 messages left', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'More chat actions' }).click();
  await expect(page.getByRole('menuitemradio', { name: 'Detailed' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Research further' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.reload();
  if (testInfo.project.name === 'desktop') {
    await citation.focus();
    await page.keyboard.press('Enter');
  } else {
    await citation.tap();
  }
  const line = page.locator('[data-cited-line="9"]:visible');
  await expect(line).toContainText('Friday — Close your notes and take a three-question practice quiz.');
  await expect(page.locator('[data-cited-line]:visible')).toHaveCount(1);
  await expect(line).toBeInViewport({ ratio: 0.98 });
  await page.screenshot({ path: testInfo.outputPath('revision-passage.png') });
  if (testInfo.project.name === 'mobile-390') {
    const banner = page.locator('[data-guest-banner]');
    await expect(banner).toBeHidden();
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await page.getByRole('tab', { name: 'Chat', exact: true }).click();
    await expect(banner).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expect(chat).toBeInViewport({ ratio: 1 });
  }
  await chat.fill('Orbital velocity of Saturn?');
  await chat.press('Enter');
  await expect(page.getByText(/couldn't find a matching passage/).first()).toBeVisible();
  await verify();
});
