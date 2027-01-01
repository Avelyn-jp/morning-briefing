import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));

export function esc(value) {
  return String(value).replace(/[&<>"]/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]
  ));
}

export function safeUrl(url) {
  return /^https?:\/\//i.test(String(url || '')) ? String(url) : '#';
}

function toNum(v) {
  if (v == null || v === '' || v === '—') return Number.NaN;
  return Number(v);
}

export function classifyTemp(v) {
  const n = toNum(v);
  if (Number.isNaN(n)) return '';
  if (n <= 5) return 'val-blue';
  if (n >= 30) return 'val-red';
  return '';
}

export function classifyPop(v) {
  const n = toNum(v);
  if (Number.isNaN(n)) return '';
  if (n >= 70) return 'val-red';
  if (n >= 50) return 'val-yellow';
  return '';
}

export function classifyWind(v) {
  const n = toNum(v);
  if (Number.isNaN(n)) return '';
  if (n >= 10) return 'val-red';
  if (n >= 5) return 'val-yellow';
  return '';
}

function fmt(v, oneDecimal) {
  if (v == null || v === '' || v === '—') return '—';
  return oneDecimal ? Number(v).toFixed(1) : String(v);
}

function wxId(kind, hour) {
  if (kind === 'sunny') return (hour === 18 || hour === 21 || hour === 0) ? 'wx-moon' : 'wx-sun';
  if (kind === 'partly-cloudy') return 'wx-pc';
  if (kind === 'rain') return 'wx-rain';
  if (kind === 'snow') return 'wx-snow';
  return 'wx-cloud';
}

function minifyCss(css) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{}:;,>~])\s*/g, '$1')
    .replace(/;}/g, '}')
    .trim();
}

function compactJs(js) {
  return js
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('//'))
    .join('\n');
}

export function renderInnerHtml(d) {
  const dayCls = d.day === 'Sat' ? 'is-sat' : d.day === 'Sun' ? 'is-sun' : '';
  const slots = d.weather.slots;
  const heads = slots.map((s) => `<th>${esc(s.hour)}</th>`).join('');
  const icons = slots.map((s) => `<td><span class="wx-icon" role="img" aria-label="${esc(s.label)}"><svg aria-hidden="true"><use href="#${wxId(s.icon, s.hour)}"/></svg></span></td>`).join('');
  const temps = slots.map((s) => {
    const c = classifyTemp(s.temp);
    return `<td class="temp-cell${c ? ' ' + c : ''}">${esc(fmt(s.temp, true))}</td>`;
  }).join('');
  const pops = slots.map((s) => {
    const c = classifyPop(s.pop);
    return `<td${c ? ` class="${c}"` : ''}>${esc(fmt(s.pop, false))}</td>`;
  }).join('');
  const winds = slots.map((s) => {
    const c = classifyWind(s.wind);
    return `<td${c ? ` class="${c}"` : ''}>${esc(fmt(s.wind, false))}</td>`;
  }).join('');

  const isAlert = Boolean(d.weather.warning && d.weather.warning !== 'なし');
  let metaHtml = `<div class="meta-row"><span class="meta-ico" aria-hidden="true"><svg><use href="#ic-coat"/></svg></span><div class="meta-body"><span class="meta-label">服装</span><span class="meta-value">${esc(d.weather.outfit)}${d.weather.outfitNote ? `<span class="meta-note">（${esc(d.weather.outfitNote)}）</span>` : ''}</span></div></div>`;
  if (d.weather.rainGear) {
    metaHtml += `<div class="meta-row"><span class="meta-ico" aria-hidden="true"><svg><use href="#ic-umb"/></svg></span><div class="meta-body"><span class="meta-label">雨具</span><span class="meta-value">${esc(d.weather.rainGear)}</span></div></div>`;
  }
  metaHtml += `<div class="meta-row${isAlert ? ' is-alert' : ''}"><span class="meta-ico" aria-hidden="true"><svg><use href="#ic-warn"/></svg></span><div class="meta-body"><span class="meta-label">警報</span><span class="meta-value">${esc(d.weather.warning)}</span></div></div>`;

  const newsHtml = d.news.groups.map((g) => {
    const slug = ['defense', 'ai', 'world'].includes(g.slug) ? g.slug : 'world';
    const items = g.items.map((it) => (
      `<article class="news-item"><h2 class="news-headline">${esc(it.headline)}</h2>` +
      `<p class="news-point"><span class="news-label">要点</span>${esc(it.point)}</p>` +
      `<p class="news-bg"><span class="news-label">背景</span>${esc(it.background)}</p></article>`
    )).join('');
    return `<div class="news-group cat-${slug}"><span class="news-cat">${esc(g.category)}</span>${items}</div>`;
  }).join('');

  const sourcesHtml = d.sources.map((s) => (
    `<a href="${esc(safeUrl(s.url))}" target="_blank" rel="noopener">${esc(s.label)}</a>`
  )).join('');

  return [
    `<header><div class="brand">MORNING BRIEFING</div><div class="date" id="hdrDate">${esc(d.date)} <span class="date-day ${dayCls}">${esc(d.day)}</span></div></header>`,
    `<section class="card card-weather"><div class="section-title" id="wxTitle">WEATHER &amp; OUTFIT（${esc(d.weather.location)}）</div><p class="lead" id="wxLead">${esc(d.weather.lead)}</p>`,
    `<table class="weather-table" id="wxTbl" aria-label="千代田区の3時間天気"><thead><tr><th>時</th>${heads}</tr></thead><tbody><tr><th>天気</th>${icons}</tr><tr><th>℃</th>${temps}</tr><tr><th>降水%</th>${pops}</tr><tr><th>風m</th>${winds}</tr></tbody></table>`,
    `<div class="meta-list" id="wxMeta">${metaHtml}</div></section>`,
    `<section class="card card-news"><div class="section-title">TOP NEWS（過去24時間）</div><p class="lead" id="nwLead">${esc(d.news.lead)}</p><div id="nwBody">${newsHtml}</div></section>`,
    `<section class="card card-phrase"><div class="section-title">TODAY'S PHRASE</div><p class="lead" id="phLead">${esc(d.phrase.lead)}</p>`,
    `<div class="phrase-hero"><div class="phrase-en" id="phraseEn">${esc(d.phrase.en)}</div><div class="phrase-ja" id="phJa">${esc(d.phrase.ja)}</div>`,
    `<div class="phrase-actions"><button type="button" class="pill-btn" id="speakBtn">🔊 聴く</button><button type="button" class="pill-btn" id="copyBtn">コピー</button></div></div>`,
    `<div class="phrase-grid"><p class="phrase-detail" id="phScene"><strong>使う場面：</strong>${esc(d.phrase.scene)}</p><p class="phrase-detail" id="phNote"><strong>ひとこと：</strong>${esc(d.phrase.note)}</p></div></section>`,
    `<section class="card card-spark"><svg class="spark-ornament" viewBox="0 0 64 64" fill="none" aria-hidden="true"><path d="M32 6l4.5 15.5L52 26l-15.5 4.5L32 46l-4.5-15.5L12 26l15.5-4.5L32 6z" fill="currentColor"/><circle cx="51" cy="13" r="2.2" fill="currentColor"/><circle cx="15" cy="49" r="1.8" fill="currentColor"/></svg>`,
    `<div class="section-title">TODAY'S SPARK</div><p class="lead" id="spLead">${esc(d.spark.lead)}</p><p class="spark-body" id="spBody">${esc(d.spark.body)}</p>`,
    `<button type="button" class="spark-action" id="sparkAction" aria-pressed="false"><span class="spark-check" aria-hidden="true">✓</span><span><span class="spark-action-tag">今日の小さな楽しみ（タップでチェック）</span><span id="spActText">${esc(d.spark.action)}</span></span></button></section>`,
    `<footer><div id="srcLinks">出典：${sourcesHtml}</div><div class="pwa-hint" id="pwaHint"><span>ホーム画面に追加すると次回から一瞬で開きます</span><button type="button" id="pwaInstallBtn">追加</button></div></footer>`,
  ].join('');
}

export function renderBriefingHtml(data) {
  let tpl = fs.readFileSync(path.join(root, 'template.html'), 'utf8');
  tpl = tpl.replace(/<style>([\s\S]*?)<\/style>/, (_, css) => `<style>${minifyCss(css)}</style>`);
  tpl = tpl.replace(/<script>([\s\S]*?)<\/script>/g, (_, js) => `<script>${compactJs(js)}</script>`);
  tpl = tpl.replace(/>\s+</g, '><').trim();
  const mood = ['sunny', 'partly-cloudy', 'cloudy', 'rain', 'snow'].includes(data.weather.mood)
    ? data.weather.mood
    : 'sunny';
  const meta = JSON.stringify({ date: data.date, updatedAt: data.updatedAt || '' }).replace(/</g, '\\u003c');
  return tpl
    .replace('/*MOOD*/', () => mood)
    .replace('/*INITIAL_META*/', () => meta)
    .replace('<!--SSR_CONTENT-->', () => renderInnerHtml(data));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const data = JSON.parse(fs.readFileSync(path.join(root, 'briefing.json'), 'utf8'));
  const html = renderBriefingHtml(data);
  fs.writeFileSync(path.join(root, 'index.html'), html, 'utf8');
  const raw = Buffer.byteLength(html, 'utf8');
  const gz = zlib.gzipSync(html).length;
  console.log(`Built index.html (${raw} bytes raw / ${gz} bytes gzip) for ${data.date} ${data.day}`);
}
