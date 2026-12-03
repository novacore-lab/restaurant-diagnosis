import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const sites = new Map([
  ['novacore-lab/restaurant-diagnosis', 'https://novacore-lab.github.io/restaurant-diagnosis/'],
  ['novacore-lab/reloop-lp', 'https://novacore-lab.github.io/reloop-lp/'],
  ['novacore-lab/tenshoku-shindan', 'https://novacore-lab.github.io/tenshoku-shindan/'],
  ['novacore-lab/konkatsu-psychology-lab', 'https://novacore-lab.github.io/konkatsu-psychology-lab/'],
]);
const siteUrl = sites.get(process.env.GITHUB_REPOSITORY);
assert.ok(siteUrl, 'Repository does not have an IndexNow site configured');
const site = new URL(siteUrl);
const jekyll = process.env.GITHUB_REPOSITORY === 'novacore-lab/konkatsu-psychology-lab';
const read = name => readFileSync(name, 'utf8');
const normal = content => content.replaceAll('\r\n', '\n').trimEnd();
const before = process.env.BEFORE_COMMIT;
assert.match(before ?? '', /^[a-f0-9]{40}$/);
const changed = execFileSync('git', [
  'diff', '--name-only', '--diff-filter=AM', before, 'HEAD', '--', jekyll ? '*.md' : '*.html',
], { encoding: 'utf8' }).trim().split(/\r?\n/).filter(Boolean);
const sitemap = new URL('sitemap.xml', site).href;

function sitemapUrls(xml) {
  return [...xml.matchAll(/<loc>\s*([^<]+)\s*<\/loc>/g)].map(([, address]) => new URL(address.trim().replaceAll('&amp;', '&')))
    .filter(page => page.origin === site.origin && page.pathname.startsWith(site.pathname) && !page.search && !page.hash);
}

async function publicText(address) {
  const url = new URL(address);
  url.searchParams.set('check', Date.now());
  try {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10000) });
    return response.ok ? await response.text() : null;
  } catch {
    return null;
  }
}

async function waitForPublish(check, message) {
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    const ready = await check();
    if (ready) return ready;
    await delay(5000);
  }
  throw new Error(message);
}

// Jekyll publishes an index of source paths and their rendered URLs with each build.
async function jekyllUrls() {
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const buildIndex = new URL('site-build-index.json', site).href;
  return waitForPublish(async () => {
    const [index, xml] = await Promise.all([publicText(buildIndex), publicText(sitemap)]);
    if (index === null || xml === null) return false;
    let build;
    try { build = JSON.parse(index); } catch { return false; }
    if (build?.revision !== revision || !Array.isArray(build.pages)) return false;
    const canonical = new Set(sitemapUrls(xml).map(page => page.href));
    const urls = [...new Set(build.pages.filter(page => changed.includes(page.source?.replace(/^\.\//, '')))
      .map(page => new URL(page.url, site).href).filter(url => canonical.has(url)))];
    const pages = await Promise.all(urls.map(publicText));
    return pages.every(page => page !== null) ? urls : false;
  }, 'The checked-out Jekyll revision and its sitemap are not live');
}

const localSitemap = jekyll ? null : read('sitemap.xml');
const publishable = new Map();
if (!jekyll) {
  for (const page of sitemapUrls(localSitemap)) {
    const file = page.pathname.slice(site.pathname.length) || 'index.html';
    if (/^[a-z0-9][a-z0-9-]*\.html$/.test(file)) publishable.set(file, page.href);
  }
  assert.ok(publishable.size, 'No eligible pages found in the checked-out sitemap');
}
const pages = changed.filter(file => publishable.has(file));
const staticUrls = pages.map(file => publishable.get(file));
if (process.argv.includes('--dry-run') || (jekyll ? !changed.length : !staticUrls.length)) {
  console.log(JSON.stringify(jekyll ? { submitted: false, sources: changed } : { submitted: false, urls: staticUrls }));
  process.exit(0);
}
const urlList = jekyll ? await jekyllUrls() : staticUrls;
if (!urlList.length) {
  console.log(JSON.stringify({ submitted: false, urls: [] }));
  process.exit(0);
}

const [proof, ...otherProofs] = readdirSync('.').filter(name => /^[a-f0-9]{32}\.txt$/.test(name));
assert.ok(proof && !otherProofs.length, 'Expected one IndexNow ownership file');
const keyLocation = new URL(proof, site).href;
const key = read(proof).trim();
assert.ok(key === proof.slice(0, -4), 'IndexNow ownership file does not match its filename');
const expected = new Map(pages.map(file => [publishable.get(file), normal(read(file))]));
expected.set(keyLocation, key);
if (!jekyll) expected.set(sitemap, normal(localSitemap));

// GitHub Pages serves the files asynchronously after the push.
await waitForPublish(async () => {
  await Promise.all([...expected].map(async ([address, content]) => {
    const live = await publicText(address);
    if (live !== null && normal(live) === content) expected.delete(address);
  }));
  return expected.size === 0;
}, 'The checked-out pages, sitemap or ownership file are not live');

const response = await fetch('https://api.indexnow.org/indexnow', {
  method: 'POST',
  headers: { 'content-type': 'application/json; charset=utf-8' },
  body: JSON.stringify({ host: site.host, key, keyLocation, urlList }),
  redirect: 'error',
  signal: AbortSignal.timeout(15000),
});
assert.ok(response.status === 200 || response.status === 202, `IndexNow returned HTTP ${response.status}`);
console.log(JSON.stringify({ submitted: true, httpStatus: response.status, urls: urlList }));
