import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const root = import.meta.dirname;
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const exists = (f) => fs.existsSync(path.join(root, f));

test('PWA assets exist and manifest is valid', () => {
  for (const f of ['manifest.webmanifest', 'sw.js', 'icon.svg', 'icon-192.png', 'icon-512.png']) {
    assert.ok(exists(f), `${f} missing`);
  }
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.name, 'Morning Briefing');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
  for (const ic of manifest.icons) {
    assert.ok(exists(ic.src.replace(/^\.\//, '')), `icon file missing: ${ic.src}`);
  }
});

test('briefing.json follows required schema, rules, and history consistency', () => {
  assert.ok(exists('briefing.json'), 'briefing.json missing');
  const data = JSON.parse(read('briefing.json'));
  assert.match(data.date, /^\d{4}\.\d{2}\.\d{2}$/);
  assert.match(data.day, /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)$/);

  assert.deepEqual(data.weather.slots.map((s) => s.hour), [6, 9, 12, 15, 18, 21, 0]);
  assert.ok(data.weather.lead.length > 0);
  assert.ok(data.weather.outfit.length > 0);
  assert.ok(data.weather.warning.length > 0);
  const maxRain = Math.max(...data.weather.slots.map((s) => s.rainMm ?? 0));
  if (maxRain < 1) {
    assert.equal(data.weather.rainGear ?? null, null, 'rainGear must be omitted when rain < 1mm');
  }

  // Forbidden negative display words in weather fields
  for (const val of [data.weather.lead, data.weather.outfit, data.weather.outfitNote || '', data.weather.rainGear || '', data.weather.warning]) {
    assert.doesNotMatch(val, /いらない|該当なし|不要/);
  }

  assert.equal(data.news.groups.length, 3);
  for (const g of data.news.groups) {
    assert.ok(g.items.length >= 1 && g.items.length <= 2, `${g.category} should have 1-2 items`);
    for (const item of g.items) {
      assert.ok(item.headline && item.point && item.background);
    }
  }

  assert.ok(data.phrase.en && data.phrase.ja && data.phrase.scene && data.phrase.note);
  assert.ok(data.spark.body.length >= 200 && data.spark.body.length <= 300,
    `spark body length ${data.spark.body.length} out of 200-300`);
  assert.ok(data.spark.action.length > 0);
  assert.ok(Array.isArray(data.sources) && data.sources.length >= 3);
  for (const s of data.sources) {
    assert.match(s.url, /^https?:\/\//i, `unsafe source url: ${s.url}`);
  }

  const history = JSON.parse(read('history.json'));
  assert.equal(history.phrases[0], data.phrase.en);
  assert.equal(new Set(history.phrases).size, history.phrases.length, 'duplicate phrases in history');
  assert.equal(new Set(history.sparks).size, history.sparks.length, 'duplicate sparks in history');
});

test('index.html dynamically matches briefing.json and meets performance & PWA budgets', () => {
  const data = JSON.parse(read('briefing.json'));
  const html = read('index.html');
  assert.match(html, /<title>Morning Briefing<\/title>/);
  assert.match(html, /rel="manifest"[^>]*href="\.\/manifest\.webmanifest"/);
  assert.match(html, /name="theme-color"/);
  assert.match(html, /serviceWorker\.register/);
  assert.match(html, /briefing\.json/);
  assert.match(html, /visibilitychange/);
  assert.match(html, /contain:\s*layout style/);

  // Zero external CSS, JS, fonts, or image URLs
  assert.doesNotMatch(html, /<link[^>]+rel="stylesheet"[^>]+https?:\/\//i);
  assert.doesNotMatch(html, /<script[^>]+src="https?:\/\//i);
  assert.doesNotMatch(html, /fonts\.googleapis\.com|cdn\.|unpkg\.com|jsdelivr/i);
  assert.doesNotMatch(html, /<img[^>]+src="https?:\/\//i);

  // Header must ONLY have MORNING BRIEFING + current briefing.json date & day
  const headerMatch = html.match(/<header[^>]*>([\s\S]*?)<\/header>/i);
  assert.ok(headerMatch, 'header missing');
  const headerText = headerMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  assert.equal(headerText, `MORNING BRIEFING ${data.date} ${data.day}`);

  // Fast mobile transfer budget: <= 16KB gzip (fits single TCP CWND) and < 40KB raw
  const rawBytes = Buffer.byteLength(html, 'utf8');
  const gzBytes = zlib.gzipSync(html).length;
  assert.ok(gzBytes <= 16384, `index.html gzipped too large: ${gzBytes}B`);
  assert.ok(rawBytes < 40960, `index.html raw too large: ${rawBytes}B`);

  assert.match(html, /WEATHER &amp; OUTFIT（/);
  assert.match(html, /TOP NEWS（過去24時間）/);
  assert.match(html, /TODAY'S PHRASE/);
  assert.match(html, /TODAY'S SPARK/);

  if (data.weather.tomorrow) {
    assert.match(html, /明日の天気/);
    assert.match(html, new RegExp(data.weather.tomorrow.date.replace('/', '\\/')));
  }
  assert.doesNotMatch(html, /speakBtn|copyBtn|sparkAction/);

  const visibleHtml = html.replace(/<script>[\s\S]*?<\/script>/g, '');
  if (!data.weather.rainGear) {
    assert.doesNotMatch(visibleHtml, /雨具/);
  } else {
    assert.match(visibleHtml, /雨具/);
  }
});

test('build.mjs thresholds, rainGear, XSS escaping, and URL sanitization work cleanly', async () => {
  const { renderBriefingHtml, renderInnerHtml, classifyTemp, classifyPop, classifyWind, safeUrl } = await import('./build.mjs');

  assert.equal(classifyTemp(5.0), 'val-blue');
  assert.equal(classifyTemp(5.1), '');
  assert.equal(classifyTemp(30.0), 'val-red');
  assert.equal(classifyTemp(29.9), '');
  assert.equal(classifyTemp(''), '');
  assert.equal(classifyTemp('—'), '');
  assert.equal(classifyTemp(null), '');

  assert.equal(classifyPop(49), '');
  assert.equal(classifyPop(50), 'val-yellow');
  assert.equal(classifyPop(69), 'val-yellow');
  assert.equal(classifyPop(70), 'val-red');
  assert.equal(classifyPop(''), '');

  assert.equal(classifyWind(4), '');
  assert.equal(classifyWind(5), 'val-yellow');
  assert.equal(classifyWind(9), 'val-yellow');
  assert.equal(classifyWind(10), 'val-red');
  assert.equal(classifyWind(''), '');

  assert.equal(safeUrl('https://tenki.jp/'), 'https://tenki.jp/');
  assert.equal(safeUrl('javascript:alert(1)'), '#');

  // Fixture: threshold coloring & rainGear
  const fixture = JSON.parse(read('briefing.json'));
  fixture.weather.slots[0].temp = 3.5;
  fixture.weather.slots[1].temp = 31.2;
  fixture.weather.slots[2].pop = 55;
  fixture.weather.slots[3].pop = 80;
  fixture.weather.slots[4].wind = 6;
  fixture.weather.slots[5].wind = 12;
  fixture.weather.rainGear = '折りたたみ傘（夕方〜夜）';
  const rendered = renderInnerHtml(fixture);
  assert.match(rendered, /val-blue[^>]*>3\.5</);
  assert.match(rendered, /val-red[^>]*>31\.2</);
  assert.match(rendered, /val-yellow[^>]*>55</);
  assert.match(rendered, /val-red[^>]*>80</);
  assert.match(rendered, /val-yellow[^>]*>6</);
  assert.match(rendered, /val-red[^>]*>12</);
  assert.match(rendered, /雨具.*折りたたみ傘（夕方〜夜）/);

  // XSS & script-breakout safety
  const xss = JSON.parse(read('briefing.json'));
  xss.date = '2027.01.02</script><script>alert(1)</script>';
  xss.phrase.en = '<img src=x onerror=alert(1)>';
  xss.sources = [{ label: 'bad', url: 'javascript:alert(1)' }];
  const out = renderBriefingHtml(xss);
  assert.doesNotMatch(out, /<img src=x onerror=alert\(1\)>/);
  assert.doesNotMatch(out, /javascript:alert\(1\)/);
  assert.doesNotMatch(out, /<\/script><script>alert\(1\)/);
  assert.match(out, /\\u003c\/script>/);
});

test('fetch-weather.mjs computes outfit, rainGear, tomorrow, and warnings accurately', async () => {
  const { computeOutfit, computeRainGear, parseTenkiWarn, parseTenkiTomorrow } = await import('./fetch-weather.mjs');

  assert.deepEqual(computeOutfit([
    { hour: 6, icon: 'sunny', temp: 5.8, wind: 1 },
    { hour: 9, icon: 'sunny', temp: 9.0, wind: 1 },
    { hour: 12, icon: 'sunny', temp: 15.8, wind: 4 },
    { hour: 18, icon: 'sunny', temp: 5.1, wind: 6 },
    { hour: 21, icon: 'sunny', temp: 3.5, wind: 5 },
  ]), { outfit: '長袖＋コート＋マフラー・手袋', outfitNote: '脱ぎ着しやすく' });

  assert.deepEqual(computeOutfit([
    { hour: 6, icon: 'sunny', temp: 20.0, wind: 2 },
    { hour: 12, icon: 'sunny', temp: 27.0, wind: 3 },
  ]), { outfit: '半袖', outfitNote: null });

  assert.equal(computeRainGear([{ hour: 15, rainMm: 0.4 }]), null);
  assert.equal(computeRainGear([{ hour: 18, rainMm: 1.2 }, { hour: 21, rainMm: 2.0 }]), '折りたたみ傘（夜）');
  assert.equal(computeRainGear([{ hour: 9, rainMm: 4.0 }]), '長傘（朝）');

  assert.equal(
    parseTenkiWarn('<table class="warn-list-table"><tr><td><p class="warn-kind-entries"><span class="warn-lv2">強風注意報</span><span class="warn-lv2">雷注意報</span></p></td></tr></table>'),
    '強風注意報・雷注意報'
  );
  assert.equal(
    parseTenkiWarn('<table class="warn-list-table"><tr><td><p class="not-announced">発表なし</p></td></tr></table>'),
    'なし'
  );

  const fakeTomorrowHtml = `
    <table id="forecast-point-3h-tomorrow">
      <tr class="hour"><td>06</td><td>09</td><td>12</td><td>15</td></tr>
      <tr class="weather"><td><p>晴れ</p></td><td><p>曇り</p></td><td><p>小雨</p></td><td><p>曇り</p></td></tr>
      <tr class="temperature"><td><span>2.5</span></td><td><span>8.0</span></td><td><span>11.2</span></td><td><span>5.0</span></td></tr>
      <tr class="prob-precip"><td><span>10</span></td><td><span>30</span></td><td><span>60</span></td><td><span>20</span></td></tr>
      <tr class="precipitation"><td><span>0</span></td><td><span>0</span></td><td><span>2</span></td><td><span>0</span></td></tr>
      <tr class="wind-speed"><td><span>2</span></td><td><span>4</span></td><td><span>6</span></td><td><span>3</span></td></tr>
    </table>`;
  const tmr = parseTenkiTomorrow(fakeTomorrowHtml, Date.UTC(2027, 0, 1, 0, 0, 0));
  assert.ok(tmr, 'parseTenkiTomorrow should parse valid tomorrow table');
  assert.equal(tmr.date, '1/2');
  assert.equal(tmr.day, 'Sat');
  assert.equal(tmr.icon, 'rain');
  assert.equal(tmr.tempMin, 2.5);
  assert.equal(tmr.tempMax, 11.2);
  assert.equal(tmr.maxPop, 60);
  assert.equal(tmr.maxWind, 6);
  assert.ok(tmr.rainGear, 'tomorrow rain >= 1mm should set rainGear');
  assert.equal(parseTenkiTomorrow('<html>no table</html>', Date.UTC(2027, 0, 1)), null);
});

test('generate-briefing.mjs validates constraints and merges grounded citations safely', async () => {
  const { extractModelText, extractCitations, validateGenerated, buildBriefingPayload } = await import('./generate-briefing.mjs');

  const fakeInteraction = {
    steps: [
      { type: 'google_search_call', arguments: { queries: ['NHK ニュース'] } },
      {
        type: 'model_output',
        content: [{
          type: 'text',
          text: '{"ok":true}',
          annotations: [
            { type: 'url_citation', title: 'NHK', url: 'https://www3.nhk.or.jp/' },
            { type: 'url_citation', title: 'bad', url: 'javascript:alert(1)' },
          ],
        }],
      },
    ],
  };
  assert.equal(extractModelText(fakeInteraction), '{"ok":true}');
  assert.deepEqual(extractCitations(fakeInteraction), [{ label: 'NHK', url: 'https://www3.nhk.or.jp/' }]);

  const hist = { phrases: ['Old phrase'], sparks: ['Old spark'] };
  const bad = {
    weatherLead: '傘は不要です。',
    news: { lead: 'x', groups: [] },
    phrase: { en: 'Old phrase', ja: 'x', lead: 'x', scene: 'x', note: 'x' },
    spark: { topic: 'Old spark', lead: 'x', body: '短すぎ', action: 'x' },
  };
  const errs = validateGenerated(bad, hist);
  assert.ok(errs.length >= 4, `expected >=4 validation errors, got ${errs.length}`);

  const good = {
    weatherLead: '晴れて穏やかな一日になります。',
    news: {
      lead: '今日の焦点です。',
      groups: [
        { category: '防衛・自衛隊・国内防衛産業', slug: 'defense', items: [{ headline: 'a', point: 'b', background: 'c' }] },
        { category: 'AI・データテック', slug: 'ai', items: [{ headline: 'a', point: 'b', background: 'c' }] },
        { category: '国内外の主要ニュース', slug: 'world', items: [{ headline: 'a', point: 'b', background: 'c' }] },
      ],
    },
    phrase: { en: 'Brand new!', ja: '新しい！', lead: 'l', scene: 's', note: 'n' },
    spark: { topic: 'New topic', lead: 'l', body: 'あ'.repeat(240), action: '空を見る' },
    sources: [{ label: 'evil', url: 'javascript:alert(1)' }],
  };
  assert.deepEqual(validateGenerated(good, hist), []);

  const payload = buildBriefingPayload({
    date: '2027.01.02',
    day: 'Sat',
    updatedAt: '2027-01-02T05:45:00+09:00',
    weather: { location: '市ヶ谷・千代田区', mood: 'sunny', slots: [], outfit: '長袖＋コート', outfitNote: null, rainGear: null, warning: 'なし' },
    gen: good,
    citations: [{ label: 'NHK', url: 'https://www3.nhk.or.jp/' }],
  });
  assert.equal(payload.sources.length, 3);
  assert.ok(payload.sources.every((s) => /^https:\/\//.test(s.url)));
});
