// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds. Foliofen CLI; Section 7 attribution terms in ATTRIBUTION.md.
import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import { loginToMyChartWithEnv } from '../src/browser/mychart-auth.js';

const portalUrl = 'https://portal.example.test/mychart';
const env = { MYCHART_USERNAME: 'synthetic-user', MYCHART_PASSWORD: 'synthetic-password' };

function loginFixture(landingUrl, formUrl = landingUrl) {
  const location = new URL(landingUrl);
  const element = {
    getAttribute: () => '',
    getBoundingClientRect: () => ({ width: 80, height: 24 }),
    focus() {},
    dispatchEvent() {},
  };
  const username = { ...element, type: 'text', value: '' };
  const password = { ...element, type: 'password', value: '' };
  let submitted = false;
  const formVisible = () => location.href === formUrl && !submitted;
  const document = {
    body: { get innerText() { return submitted ? 'Menu' : 'Sign in'; } },
    querySelector: () => formVisible() ? password : null,
    querySelectorAll(selector) {
      if (selector === 'input') return formVisible() ? [username, password] : [];
      if (selector === 'a, button, [role="button"]') {
        return [{ ...element, innerText: 'Access MyChart', href: formUrl }];
      }
      return [{ ...element, innerText: 'Sign in', click() { submitted = true; } }];
    },
  };
  const context = { document, location, Event, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) };
  const evaluate = (fn, ...args) => runInNewContext(`(${fn})`, context)(...args);
  const page = {
    url: () => location.href,
    setDefaultTimeout() {},
    async waitForNavigation() {},
    async evaluate(fn, ...args) { return evaluate(fn, ...args); },
    async evaluateHandle(fn, ...args) {
      const handle = evaluate(fn, ...args);
      return {
        async evaluate(fn, ...args) { return evaluate(fn, handle, ...args); },
        async dispose() {},
      };
    },
  };
  return { browser: { pages: async () => [page] }, username, password, submitted: () => submitted };
}

test('environment login fills a form on the configured HTTPS origin across paths', async () => {
  const fixture = loginFixture(`${portalUrl}/signin`);
  const result = await loginToMyChartWithEnv(fixture.browser, {
    session: { mychartUrl: 'https://PORTAL.example.test:443/mychart/start' },
    env,
  });
  assert.equal(result.status, 'logged_in');
  assert.equal(fixture.username.value, env.MYCHART_USERNAME);
  assert.equal(fixture.password.value, env.MYCHART_PASSWORD);
  assert.equal(fixture.submitted(), true);
});

test('environment login refuses a cross-origin form reached through the portal access link', async () => {
  const fixture = loginFixture(portalUrl, 'https://identity.example.test/signin');
  await assert.rejects(
    loginToMyChartWithEnv(fixture.browser, { session: { mychartUrl: portalUrl }, env }),
    /configured HTTPS portal origin/,
  );
  assert.equal(fixture.username.value, '');
  assert.equal(fixture.password.value, '');
  assert.equal(fixture.submitted(), false);
});

test('environment login checks the scheme and port of the credential document', async () => {
  for (const url of ['http://portal.example.test/mychart', 'https://portal.example.test:8443/mychart']) {
    const fixture = loginFixture(url);
    await assert.rejects(
      loginToMyChartWithEnv(fixture.browser, { session: { mychartUrl: portalUrl }, env }),
      /configured HTTPS portal origin/,
    );
    assert.equal(fixture.username.value, '');
    assert.equal(fixture.password.value, '');
    assert.equal(fixture.submitted(), false);
  }
});

test('environment login requires an explicitly configured HTTPS portal', async () => {
  for (const mychartUrl of [undefined, 'http://portal.example.test/mychart', 'invalid']) {
    const fixture = loginFixture(portalUrl);
    await assert.rejects(
      loginToMyChartWithEnv(fixture.browser, { session: { mychartUrl }, env }),
      /requires a configured HTTPS MyChart portal URL/,
    );
    assert.equal(fixture.submitted(), false);
  }
});
