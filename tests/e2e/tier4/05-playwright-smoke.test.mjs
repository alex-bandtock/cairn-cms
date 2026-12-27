/**
 * Tier 4 — Pillar 5: Headless Playwright Browser Visual & Functional Smoke
 *
 * Strictly opaque-box browser verification using `launchPlaywrightBrowser()` &
 * `attachPageErrorCollectors(page)` with resilient semantic ARIA/role/label/text/`dialog[open]`
 * locators and ZERO console/page/5xx error tolerance:
 *   - Admin Studio (`CAIRN_BASE_URL`):
 *       Auth (`/login` or `/setup`), Dashboard KPIs & warm Scottish editorial CSS palette,
 *       Content Types / Blueprints `<dialog>` open + Escape close, Entries search + editor +
 *       native `<dialog>` Escape + save/publish, Media Library WCAG alt-text controls,
 *       Integrate Hub API keys/webhooks/snippets.
 *   - Astro Charity Starter (`CAIRN_ASTRO_URL`):
 *       Forth Community Pantry (`SC049812`) visible content, landmarks, every `<img>` loaded
 *       (`complete === true && naturalWidth > 0`) with `fm=webp`, `en-GB`/`gd` toggle,
 *       and `?preview=1` visible draft banner.
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { getConfig } from '../helpers/config.mjs';
import {
  launchPlaywrightBrowser,
  attachPageErrorCollectors,
} from '../helpers/process-utils.mjs';

const cfg = getConfig();

/**
 * Helper to wait briefly and check whether a locator is visible without throwing.
 */
async function isVisibleSoon(locator, timeout = 2500) {
  try {
    await locator.first().waitFor({ state: 'visible', timeout });
    return true;
  } catch {
    return false;
  }
}

/**
 * Scroll all rendered <img> elements into view so valid below-the-fold `loading="lazy"`
 * images are fetched naturally by Chromium, then wait for load/error before reporting status.
 */
async function collectLoadedImages(page) {
  return page.evaluate(async () => {
    const imgs = Array.from(document.querySelectorAll('img'));
    const nextFrame = () =>
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    for (const img of imgs) {
      if (!(img.complete && img.naturalWidth > 0)) {
        img.scrollIntoView({ behavior: 'instant', block: 'center' });
        await nextFrame();
      }
    }
    await Promise.all(
      imgs.map(
        (img) =>
          new Promise((resolve) => {
            if (img.complete) {
              resolve();
              return;
            }
            const done = () => {
              img.removeEventListener('load', done);
              img.removeEventListener('error', done);
              resolve();
            };
            img.addEventListener('load', done, { once: true });
            img.addEventListener('error', done, { once: true });
            setTimeout(done, 5000);
          })
      )
    );
    window.scrollTo(0, 0);
    return imgs.map((img) => ({
      src: img.getAttribute('src') || img.currentSrc || '',
      complete: img.complete,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
    }));
  });
}

/**
 * Wait for client-side SPA views to finish their initial async data fetch
 * (Playwright's waitForLoadState('networkidle') resolves immediately on SPA route clicks).
 */
async function waitForMainReady(page, timeout = 10000) {
  await page.locator('main').first().waitFor({ state: 'visible', timeout });
  await page
    .waitForFunction(
      () => {
        const main = document.querySelector('main');
        if (!main) return false;
        if (main.getAttribute('aria-busy') === 'true') return false;
        const statuses = Array.from(main.querySelectorAll('[role="status"]'));
        if (statuses.some((el) => /\bloading\b/i.test(el.textContent || ''))) {
          return false;
        }
        const text = (main.innerText || '').trim();
        return text.length > 0 && !/\bloading\b[^\n]*(\.{3}|…)/im.test(text);
      },
      { timeout }
    )
    .catch(() => null);
}

describe(
  'Tier 4 — Pillar 5: Headless Playwright Smoke (Admin Studio & Astro Charity Starter)',
  { skip: cfg.skipPlaywright ? 'Skipped via CAIRN_SKIP_PLAYWRIGHT=1' : false },
  () => {
    let browser = null;
    let studioContext = null;
    let studioPage = null;
    let studioErrors = null;
    let dialogEscapeVerified = false;

    before(async () => {
      const launched = await launchPlaywrightBrowser({ headless: true });
      browser = launched.browser;
      studioContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      studioPage = await studioContext.newPage();
      studioErrors = attachPageErrorCollectors(studioPage);
    });

    after(async () => {
      if (studioContext) {
        await studioContext.close().catch(() => null);
      }
      if (browser) {
        await browser.close().catch(() => null);
      }
    });

    test('5A.1 Admin Studio — Auth (/login or /setup), Dashboard KPIs & warm Scottish editorial palette', async () => {
      await studioPage.goto(`${cfg.baseUrl}/`, { waitUntil: 'networkidle', timeout: 30000 });

      // Detect whether we landed on /setup, /login, or already-authenticated dashboard
      const urlPath = new URL(studioPage.url()).pathname;
      const onSetup =
        urlPath.includes('/setup') ||
        (!urlPath.includes('/login') &&
          ((await isVisibleSoon(
            studioPage.getByRole('heading', {
              name: /initial setup|create.*admin|set up cairn|first admin/i,
            }),
            1500
          )) ||
            (await isVisibleSoon(
              studioPage.getByRole('button', {
                name: /create.*admin|complete setup|set up cairn/i,
              }),
              1000
            ))));
      const onLogin =
        !onSetup &&
        (urlPath.includes('/login') ||
          (await isVisibleSoon(studioPage.getByLabel(/email/i), 2000)));

      if (onSetup) {
        const nameInput = studioPage.getByLabel(/name/i).first();
        if (await isVisibleSoon(nameInput, 1500)) {
          await nameInput.fill(cfg.adminName);
        }
        await studioPage.getByLabel(/email/i).first().fill(cfg.adminEmail);
        await studioPage.getByLabel(/password/i).first().fill(cfg.adminPassword);
        await studioPage
          .getByRole('button', { name: /create|setup|continue|get started|sign up/i })
          .first()
          .click();
      } else if (onLogin) {
        await studioPage.getByLabel(/email/i).first().fill(cfg.adminEmail);
        await studioPage.getByLabel(/password/i).first().fill(cfg.adminPassword);
        await studioPage
          .getByRole('button', { name: /sign in|log in/i })
          .first()
          .click();
      }

      // Wait for authenticated Studio shell (<nav> and <main> landmarks) and initial stats fetch
      await studioPage.locator('nav').first().waitFor({ state: 'visible', timeout: 15000 });
      await waitForMainReady(studioPage, 15000);
      await studioPage.waitForLoadState('networkidle');

      const title = await studioPage.title();
      assert.ok(
        title.trim().length > 0 && /cairn/i.test(title),
        `Expected Admin Studio document.title to mention Cairn, got '${title}'`
      );

      // Verify Dashboard renders numeric KPI / summary metrics (not just a blank heading)
      const mainText = (await studioPage.locator('main').first().innerText()).trim();
      assert.ok(mainText.length > 40, 'Dashboard <main> must render substantive KPI content');
      assert.match(
        mainText,
        /\b\d+\b/,
        `Dashboard must render numeric KPI/stats counts, got: ${mainText.slice(0, 400)}`
      );
      assert.match(
        mainText,
        /content types?|entries|published|draft|media|assets?|alt[\s-]*text|quota/i,
        `Dashboard must render KPI/metric labels, got: ${mainText.slice(0, 400)}`
      );

      // Verify CSS stylesheets & warm Scottish editorial palette actually loaded (not unstyled default)
      const styleInfo = await studioPage.evaluate(() => {
        const bodyStyle = window.getComputedStyle(document.body);
        const rootStyle = window.getComputedStyle(document.documentElement);
        return {
          stylesheetCount: document.styleSheets.length,
          bodyBg: bodyStyle.backgroundColor,
          bodyColor: bodyStyle.color,
          rootBg: rootStyle.backgroundColor,
          fontFamily: bodyStyle.fontFamily,
        };
      });

      assert.ok(
        styleInfo.stylesheetCount > 0,
        'Admin Studio must load CSS stylesheets (document.styleSheets.length > 0)'
      );
      const effectiveBg =
        styleInfo.bodyBg && styleInfo.bodyBg !== 'rgba(0, 0, 0, 0)'
          ? styleInfo.bodyBg
          : styleInfo.rootBg;
      assert.ok(
        effectiveBg && effectiveBg !== 'rgba(0, 0, 0, 0)' && effectiveBg !== 'rgb(255, 255, 255)',
        `Expected warm Scottish editorial surface background (e.g. #F7F4EE parchment rgb(247, 244, 238)), got bodyBg='${styleInfo.bodyBg}' rootBg='${styleInfo.rootBg}'`
      );
      assert.ok(
        styleInfo.bodyColor && styleInfo.bodyColor !== 'rgb(0, 0, 0)',
        `Expected themed slate ink text color (e.g. #1F2622), got '${styleInfo.bodyColor}'`
      );

      studioErrors.assertNoErrors('Admin Studio Dashboard');
    });

    test('5A.2 Admin Studio — Content Types, Blueprints `<dialog>` & Entries Editor/Publish', async () => {
      const nav = studioPage.locator('nav').first();

      // 1. Navigate to Content Types
      const beforeCtUrl = studioPage.url();
      await nav.getByRole('link', { name: /content types/i }).first().click();
      await studioPage
        .waitForURL((u) => u.href !== beforeCtUrl, { timeout: 10000 })
        .catch(() => null);
      await studioPage.waitForLoadState('networkidle');
      await waitForMainReady(studioPage, 10000);

      const ctMainText = await studioPage.locator('main').first().innerText();
      assert.match(
        ctMainText,
        /org(?:anisation|anization|\s+profile|_profile)|events?|news|stories|fundraising|appeals?|support\s+services?|trustees?|team|policies|annual\s+reports?/i,
        `Content Types view must render actual charity blueprint/content-type items (not a blank heading), got: ${ctMainText.slice(0, 400)}`
      );

      // Test Blueprints native `<dialog>` open + Escape close if button is present
      const bpButton = studioPage.getByRole('button', { name: /blueprint/i }).first();
      if (await isVisibleSoon(bpButton, 2500)) {
        await bpButton.click();
        const openDialog = studioPage.locator('dialog[open]').first();
        await openDialog.waitFor({ state: 'visible', timeout: 5000 });
        await studioPage.keyboard.press('Escape');
        await studioPage.waitForFunction(
          () => document.querySelectorAll('dialog[open]').length === 0,
          { timeout: 5000 }
        );
        dialogEscapeVerified = true;
      }

      // 2. Navigate to Entries (scoped to <nav>, matching /\bentries\b/i first and anchored /^content$/i fallback so it never clicks "Content Types")
      const entriesPrimary = nav.getByRole('link', { name: /\bentries\b/i }).first();
      const entriesFallback = nav.getByRole('link', { name: /^content$/i }).first();
      const beforeEntriesUrl = studioPage.url();

      if (await isVisibleSoon(entriesPrimary, 3000)) {
        await entriesPrimary.click();
      } else if (await isVisibleSoon(entriesFallback, 2000)) {
        await entriesFallback.click();
      } else {
        assert.fail('Could not find Entries navigation link inside Studio <nav>');
      }
      await studioPage
        .waitForURL((u) => u.href !== beforeEntriesUrl && !/\/content-types\b/i.test(u.pathname), {
          timeout: 10000,
        })
        .catch(() => null);
      await studioPage.waitForLoadState('networkidle');
      await waitForMainReady(studioPage, 10000);
      assert.doesNotMatch(
        new URL(studioPage.url()).pathname,
        /\/content-types\b/i,
        `Entries navigation must leave /content-types, but URL remained ${studioPage.url()}`
      );

      // Verify search control exists on Entries page
      const hasSearch =
        (await studioPage.locator('search, [role="search"], input[type="search"]').count()) > 0 ||
        (await isVisibleSoon(studioPage.getByPlaceholder(/search|filter/i), 1500));
      assert.ok(hasSearch, 'Entries Manager must render an accessible search/filter control');

      // Open an existing entry row/link (or fall back to "New Entry") — NEVER click content-type filter <nav> tabs
      const tableRowLink = studioPage
        .locator('main table tbody tr a, main [role="row"] a')
        .first();
      const existingEntryLink = studioPage
        .locator('main a[href*="/entries/"]:not([href$="/new"]):not(nav a)')
        .first();
      const newEntryControl = studioPage
        .locator('main a[href$="/entries/new"]')
        .or(studioPage.getByRole('link', { name: /new entry|create entry/i }))
        .or(studioPage.getByRole('button', { name: /new entry|create entry/i }))
        .first();

      let openedEditor = false;
      for (const candidate of [tableRowLink, existingEntryLink, newEntryControl]) {
        if (await isVisibleSoon(candidate, 3000)) {
          await candidate.click();
          openedEditor = true;
          break;
        }
      }
      assert.ok(
        openedEditor,
        'Entries Manager must expose a clickable existing entry link, table row link, or New Entry button'
      );

      await studioPage.waitForLoadState('networkidle');
      await waitForMainReady(studioPage, 10000);

      // Assert form inputs / editable controls actually render inside Entry Editor
      const editorControls = studioPage.locator(
        'main input, main textarea, main select, main [contenteditable="true"]'
      );
      await editorControls.first().waitFor({ state: 'visible', timeout: 10000 });
      const inputCount = await editorControls.count();
      assert.ok(
        inputCount >= 1,
        'Entry Editor must render editable form fields or TipTap contenteditable controls'
      );

      // Trigger a non-destructive editor native `<dialog>` (Schedule / Revisions / Media / Reference)
      const dialogTriggers = [
        studioPage.getByRole('button', { name: /schedule/i }).first(),
        studioPage.getByRole('button', { name: /revisions?|history/i }).first(),
        studioPage.getByRole('button', { name: /choose media|select media|pick media|media/i }).first(),
      ];

      for (const trigger of dialogTriggers) {
        if (await isVisibleSoon(trigger, 1200)) {
          await trigger.click();
          if (await isVisibleSoon(studioPage.locator('dialog[open]'), 2500)) {
            await studioPage.keyboard.press('Escape');
            await studioPage.waitForFunction(
              () => document.querySelectorAll('dialog[open]').length === 0,
              { timeout: 5000 }
            );
            dialogEscapeVerified = true;
            break;
          }
        }
      }

      // Assert Save or Publish button is rendered and accessible
      const publishBtn = studioPage.getByRole('button', { name: /publish|save/i }).first();
      assert.ok(
        await isVisibleSoon(publishBtn, 5000),
        'Entry Editor must expose a visible Save/Publish button'
      );

      assert.ok(
        dialogEscapeVerified,
        'Expected at least one native <dialog> (Blueprints or Entry Editor) to open as dialog[open] and close cleanly via Escape'
      );

      studioErrors.assertNoErrors('Admin Studio Content Types & Entries');
    });

    test('5A.3 Admin Studio — Media Library WCAG Alt-Text Controls & Integrate Hub', async () => {
      const nav = studioPage.locator('nav').first();

      // 1. Media Library
      const beforeMediaUrl = studioPage.url();
      await nav.getByRole('link', { name: /media/i }).first().click();
      await studioPage
        .waitForURL((u) => u.href !== beforeMediaUrl, { timeout: 10000 })
        .catch(() => null);
      await studioPage.waitForLoadState('networkidle');
      await waitForMainReady(studioPage, 10000);

      const hasUploadControl =
        (await studioPage.locator('main input[type="file"]').count()) > 0 ||
        (await isVisibleSoon(studioPage.getByRole('button', { name: /upload/i }), 2500)) ||
        (await isVisibleSoon(studioPage.getByLabel(/upload/i), 1500));
      assert.ok(
        hasUploadControl,
        'Media Library must render an actual file upload input or Upload button'
      );

      const mediaText = await studioPage.locator('main').first().innerText();
      assert.match(
        mediaText,
        /alt[\s-]*text|missing\s+alt|decorative|accessibility|wcag/i,
        `Media Library must display WCAG alt-text / decorative controls (not just a blank heading), got: ${mediaText.slice(0, 400)}`
      );

      // 2. Integrate Hub
      const beforeIntegrateUrl = studioPage.url();
      await nav.getByRole('link', { name: /integrate/i }).first().click();
      await studioPage
        .waitForURL((u) => u.href !== beforeIntegrateUrl, { timeout: 10000 })
        .catch(() => null);
      await studioPage.waitForLoadState('networkidle');
      await waitForMainReady(studioPage, 10000);

      const integrateText = await studioPage.locator('main').first().innerText();
      assert.match(
        integrateText,
        /api key/i,
        `Integrate Hub must render API Keys section, got: ${integrateText.slice(0, 400)}`
      );
      assert.match(
        integrateText,
        /webhook/i,
        `Integrate Hub must render Webhooks section, got: ${integrateText.slice(0, 400)}`
      );
      assert.match(
        integrateText,
        /astro|next\.js|eleventy|curl|vanilla/i,
        `Integrate Hub must render copy-paste integration snippets, got: ${integrateText.slice(0, 400)}`
      );

      studioErrors.assertNoErrors('Admin Studio Full Journey (Dashboard -> Types -> Entries -> Media -> Integrate)');
    });

    test('5B. Astro Charity Starter — Homepage, All <img> Loaded, en-GB/gd Toggle & ?preview=1 Banner', async () => {
      const astroContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const astroPage = await astroContext.newPage();
      const astroErrors = attachPageErrorCollectors(astroPage);

      try {
        // 1. Homepage & landmarks
        await astroPage.goto(`${cfg.astroUrl}/`, { waitUntil: 'networkidle', timeout: 30000 });

        await astroPage.locator('header').first().waitFor({ state: 'visible', timeout: 10000 });
        await astroPage.locator('main').first().waitFor({ state: 'visible', timeout: 10000 });
        await astroPage.locator('footer').first().waitFor({ state: 'visible', timeout: 10000 });
        await astroPage.locator('h1').first().waitFor({ state: 'visible', timeout: 10000 });

        const bodyText = await astroPage.locator('body').innerText();
        assert.ok(
          bodyText.includes('Forth Community Pantry'),
          'Astro homepage must visibly display "Forth Community Pantry"'
        );
        assert.ok(
          bodyText.includes('SC049812'),
          'Astro homepage must visibly display OSCR number "SC049812"'
        );

        // Verify ALL rendered <img> elements loaded cleanly (`complete === true && naturalWidth > 0`)
        const imgReport = await collectLoadedImages(astroPage);
        assert.ok(imgReport.length >= 1, 'Astro homepage must render at least one <img> element');
        for (const img of imgReport) {
          assert.equal(
            img.complete && img.naturalWidth > 0,
            true,
            `Broken <img> detected on Astro homepage: ${JSON.stringify(img)}`
          );
        }
        assert.ok(
          imgReport.some((img) => /fm=webp/i.test(img.src)),
          `Expected at least one rendered Astro <img> to use fm=webp, got: ${JSON.stringify(imgReport)}`
        );

        // 2. en-GB -> gd Gaelic toggle (wait explicitly for URL change before networkidle to avoid race)
        const enMainSnapshot = (await astroPage.locator('main').first().innerText()).trim();
        const gaelicLink = astroPage.getByRole('link', { name: /gàidhlig|gaelic|\bgd\b/i }).first();
        const gaelicBtn = astroPage.getByRole('button', { name: /gàidhlig|gaelic|\bgd\b/i }).first();
        const beforeUrl = astroPage.url();

        if (await isVisibleSoon(gaelicLink, 3000)) {
          await Promise.all([
            astroPage.waitForURL((u) => u.href !== beforeUrl, { timeout: 10000 }),
            gaelicLink.click(),
          ]);
          await astroPage.waitForLoadState('networkidle');
        } else if (await isVisibleSoon(gaelicBtn, 2000)) {
          await Promise.all([
            astroPage.waitForURL((u) => u.href !== beforeUrl, { timeout: 10000 }).catch(() => null),
            gaelicBtn.click(),
          ]);
          await astroPage.waitForLoadState('networkidle');
        } else {
          assert.fail('Could not find visible Scottish Gaelic (Gàidhlig/gd) locale toggle on Astro homepage');
        }

        const gdMainSnapshot = (await astroPage.locator('main').first().innerText()).trim();
        const htmlLang = await astroPage.locator('html').getAttribute('lang');
        assert.notEqual(
          gdMainSnapshot,
          enMainSnapshot,
          'Clicking Scottish Gaelic toggle must visibly update <main> copy between en-GB and gd'
        );
        assert.ok(
          (htmlLang && /^gd\b/i.test(htmlLang)) ||
            /Fàilte|Coimhearsnachd|Lìte|Tachartasan|Naidheachdan|Biadh|Seirbheisean|Taic|Iomairt|Sgioba|Poileasaidh|Suipeir|Ghàidhlig|[ÀÈÌÒÙàèìòù]/i.test(
              gdMainSnapshot
            ),
          `Expected Gaelic view to set html[lang="gd"] or render Gaelic copy inside <main> (lang='${htmlLang}')`
        );

        // 3. Live Draft Preview Banner (`?preview=1`)
        await astroPage.goto(`${cfg.astroUrl}/?preview=1`, {
          waitUntil: 'networkidle',
          timeout: 30000,
        });
        const previewBanner = astroPage.getByText(/preview|draft/i).first();
        assert.ok(
          await isVisibleSoon(previewBanner, 5000),
          'Astro /?preview=1 must visibly render a draft/preview banner'
        );

        const previewImgReport = await collectLoadedImages(astroPage);
        for (const img of previewImgReport) {
          assert.equal(
            img.complete && img.naturalWidth > 0,
            true,
            `Broken <img> on Astro /?preview=1: ${JSON.stringify(img)}`
          );
        }

        astroErrors.assertNoErrors('Astro Charity Starter Full Journey (Home -> Gaelic -> Preview)');
      } finally {
        await astroContext.close().catch(() => null);
      }
    });
  }
);
