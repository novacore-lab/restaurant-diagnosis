import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const site = new URL('https://novacore-lab.github.io/restaurant-diagnosis/');
const publishable = new Map([
  ['index.html', site.href],
  ['fan-simulator.html', new URL('fan-simulator.html', site).href],
]);
const read = name => readFileSync(name, 'utf8');
const normal = content => content.replaceAll('\r\n', '\n').trimEnd();
const before = process.env.BEFORE_COMMIT;
assert.match(before ?? '', /^[a-f0-9]{40}$/);
const changed = execFileSync('git', [
  'diff', '--name-only', '--diff-filter=AM', before, 'HEAD', '--', ...publishable.keys(),
], { encoding: 'utf8' }).trim().split(/\r?\n/);
const pages = changed.filter(file => publishable.has(file));
const urlList = pages.map(file => publishable.get(file));

if (!urlList.length || process.argv.includes('--dry-run')) {
  console.log(JSON.stringify({ submitted: false, urls: urlList }));
  process.exit(0);
}

const [proof, ...otherProofs] = readdirSync('.').filter(name => /^[a-f0-9]{32}\.txt$/.test(name));
assert.ok(proof && !otherProofs.length, 'Expected one IndexNow ownership file');
const keyLocation = new URL(proof, site).href;
const key = read(proof).trim();
assert.ok(key === proof.slice(0, -4), 'IndexNow ownership file does not match its filename');
const sitemap = new URL('sitemap.xml', site).href;
const localSitemap = read('sitemap.xml');
for (const url of urlList) assert.ok(localSitemap.includes(`<loc>${url}</loc>`), 'Missing URL in the checked-out sitemap');
const expected = new Map(pages.map(file => [publishable.get(file), normal(read(file))]));
expected.set(keyLocation, key);
expected.set(sitemap, normal(localSitemap));

// GitHub Pages serves the files asynchronously after the push.
const deadline = Date.now() + 180000;
while (expected.size && Date.now() < deadline) {
  await Promise.all([...expected].map(async ([address, content]) => {
    const url = new URL(address);
    url.searchParams.set('check', Date.now());
    try {
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10000) });
      if (response.ok && normal(await response.text()) === content) expected.delete(address);
    } catch {
      // Allow the Pages deployment to finish before retrying.
    }
  }));
  if (expected.size) await delay(5000);
}
assert.equal(expected.size, 0, 'The checked-out pages, sitemap or ownership file are not live');

const response = await fetch('https://api.indexnow.org/indexnow', {
  method: 'POST',
  headers: { 'content-type': 'application/json; charset=utf-8' },
  body: JSON.stringify({ host: site.host, key, keyLocation, urlList }),
  redirect: 'error',
  signal: AbortSignal.timeout(15000),
});
assert.ok(response.status === 200 || response.status === 202, `IndexNow returned HTTP ${response.status}`);
console.log(JSON.stringify({ submitted: true, httpStatus: response.status, urls: urlList }));
