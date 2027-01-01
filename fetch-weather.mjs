// Fetches Chiyoda (Ichigaya) today & tomorrow 3-hour forecast and warnings from tenki.jp,
// computes outfit/outfitNote/rainGear/mood per Morning Briefing rules, and prints JSON.

const URL_3H = 'https://tenki.jp/forecast/3/16/4410/13101/3hours.html';
const URL_WARN = 'https://tenki.jp/bousai/warn/3/16/1310100/';

export function mapWeatherIcon(label) {
  const s = String(label || '');
  if (/雪|みぞれ|吹雪/.test(s)) return 'snow';
  if (/雨|雷/.test(s)) return 'rain';
  if (/晴.*曇|曇.*晴|薄曇/.test(s)) return 'partly-cloudy';
  if (/曇/.test(s)) return 'cloudy';
  if (/晴/.test(s)) return 'sunny';
  return 'cloudy';
}

export function computeMood(slots) {
  const active = slots.filter((s) => s.icon);
  if (active.some((s) => s.icon === 'snow')) return 'snow';
  if (active.some((s) => s.icon === 'rain' || (s.rainMm ?? 0) >= 1)) return 'rain';
  const sunnyCount = active.filter((s) => s.icon === 'sunny').length;
  if (sunnyCount >= Math.ceil(active.length / 2)) return 'sunny';
  return 'cloudy';
}

export function computeOutfit(slots) {
  const commuteHours = new Set([6, 9, 18, 21]);
  const commuteSlots = slots.filter((s) => commuteHours.has(s.hour) && s.temp != null);
  const allTemps = slots.map((s) => s.temp).filter((t) => t != null);
  if (!allTemps.length) return { outfit: '長袖＋ジャケット', outfitNote: null };

  const minCommute = commuteSlots.length
    ? Math.min(...commuteSlots.map((s) => s.temp))
    : Math.min(...allTemps);
  const maxTemp = Math.max(...allTemps);
  const minTemp = Math.min(...allTemps);

  const hasWindyCold = commuteSlots.some(
    (s) => s.temp <= 10 && s.wind != null && s.wind >= 5
  );

  let outfit;
  if (minCommute >= 19) {
    outfit = maxTemp >= 25 ? '半袖' : '長袖';
  } else if (minCommute >= 11) {
    outfit = '長袖＋ジャケット';
  } else if (minCommute <= 5 || hasWindyCold) {
    outfit = '長袖＋コート＋マフラー・手袋';
  } else {
    outfit = '長袖＋コート';
  }

  let outfitNote = null;
  const hasSnow = slots.some((s) => s.icon === 'snow');
  if (hasSnow) outfitNote = '滑りにくい靴';
  else if (maxTemp - minTemp >= 10) outfitNote = '脱ぎ着しやすく';

  return { outfit, outfitNote };
}

export function computeRainGear(slots) {
  const wet = slots.filter((s) => s.rainMm != null && s.rainMm >= 1);
  if (!wet.length) return null;
  const maxMm = Math.max(...wet.map((s) => s.rainMm));
  const kind = maxMm >= 3 ? '長傘' : '折りたたみ傘';
  const hrs = wet.map((s) => s.hour);
  const parts = [];
  if (hrs.some((h) => h === 6 || h === 9)) parts.push('朝');
  if (hrs.some((h) => h === 12 || h === 15)) parts.push('日中');
  if (hrs.some((h) => h === 18 || h === 21 || h === 0)) parts.push('夜');
  const when = parts.length >= 3 ? '終日' : parts.join('〜');
  return `${kind}（${when}）`;
}

function extractCells(tableHtml, trClass) {
  const m = tableHtml.match(new RegExp(`<tr[^>]*class="[^"]*\\b${trClass}\\b[^"]*"[^>]*>([\\s\\S]*?)<\\/tr>`, 'i'));
  if (!m) return [];
  return [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((x) => x[1]);
}

function cleanText(html) {
  return html.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();
}

function parseNum(s) {
  const m = String(s).match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

function parseSlotsFromTable(html, tableId) {
  const start = html.indexOf(`id="${tableId}"`);
  if (start < 0) return null;
  const end = html.indexOf('</table>', start);
  const tbl = html.slice(start, end + 8);

  const hourCells = extractCells(tbl, 'hour').map(cleanText);
  const wxCells = extractCells(tbl, 'weather');
  const tempCells = extractCells(tbl, 'temperature');
  const popCells = extractCells(tbl, 'prob-precip');
  const rainCells = extractCells(tbl, 'precipitation');
  const windCells = extractCells(tbl, 'wind-speed');

  const targetHours = [6, 9, 12, 15, 18, 21, 0];
  const byHour = new Map();
  for (let i = 0; i < hourCells.length; i++) {
    const rawH = parseNum(hourCells[i]);
    if (rawH == null) continue;
    const h = rawH === 24 ? 0 : rawH;
    const isPast = /class="past"/.test(wxCells[i] || '') || /class="past"/.test(tempCells[i] || '');
    const wxLabel = cleanText((wxCells[i] || '').replace(/<picture>[\s\S]*?<\/picture>/gi, '')) || '曇り';
    const tempVal = parseNum(cleanText(tempCells[i] || ''));
    const popRaw = cleanText(popCells[i] || '');
    const popVal = popRaw.includes('---') ? null : parseNum(popRaw);
    const rainVal = parseNum(cleanText(rainCells[i] || ''));
    const windVal = parseNum(cleanText(windCells[i] || ''));
    byHour.set(h, {
      hour: h,
      icon: mapWeatherIcon(wxLabel),
      label: wxLabel,
      temp: tempVal,
      pop: isPast && popVal == null ? null : popVal,
      wind: windVal,
      rainMm: rainVal ?? 0,
    });
  }

  return targetHours.map((h) => byHour.get(h) || {
    hour: h, icon: 'cloudy', label: '—', temp: null, pop: null, wind: null, rainMm: 0,
  });
}

function summarizeTomorrowLabel(slots) {
  const daySlots = slots.filter((s) => [6, 9, 12, 15, 18].includes(s.hour));
  const src = daySlots.length ? daySlots : slots;
  const hasSnow = src.some((s) => s.icon === 'snow');
  const hasRain = src.some((s) => s.icon === 'rain');
  const hasSun = src.some((s) => s.icon === 'sunny');
  const hasCloud = src.some((s) => s.icon === 'cloudy' || s.icon === 'partly-cloudy');
  if (hasSnow) return { icon: 'snow', label: '雪' };
  if (hasRain && hasSun) return { icon: 'rain', label: '晴れ時々雨' };
  if (hasRain) return { icon: 'rain', label: '雨' };
  if (hasSun && hasCloud) return { icon: 'partly-cloudy', label: '晴れ時々曇り' };
  if (hasSun) return { icon: 'sunny', label: '晴れ' };
  return { icon: 'cloudy', label: '曇り' };
}

export function parseTenkiTomorrow(html, baseEpochMs = Date.now()) {
  const slots = parseSlotsFromTable(html, 'forecast-point-3h-tomorrow');
  if (!slots) return null;
  const temps = slots.map((s) => s.temp).filter((v) => v != null);
  const pops = slots.map((s) => s.pop).filter((v) => v != null);
  const winds = slots.map((s) => s.wind).filter((v) => v != null);
  const tmr = new Date(baseEpochMs + (9 + 24) * 3600000);
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const { icon, label } = summarizeTomorrowLabel(slots);
  const { outfit } = computeOutfit(slots);
  return {
    date: `${tmr.getUTCMonth() + 1}/${tmr.getUTCDate()}`,
    day: days[tmr.getUTCDay()],
    icon,
    label,
    tempMin: temps.length ? Math.min(...temps) : null,
    tempMax: temps.length ? Math.max(...temps) : null,
    maxPop: pops.length ? Math.max(...pops) : null,
    maxWind: winds.length ? Math.max(...winds) : null,
    outfit,
    rainGear: computeRainGear(slots),
  };
}

export function parseTenki3h(html, baseEpochMs = Date.now()) {
  const slots = parseSlotsFromTable(html, 'forecast-point-3h-today');
  if (!slots) throw new Error('forecast-point-3h-today table not found');
  const { outfit, outfitNote } = computeOutfit(slots);
  return {
    location: '市ヶ谷・千代田区',
    mood: computeMood(slots),
    slots,
    outfit,
    outfitNote,
    rainGear: computeRainGear(slots),
    tomorrow: parseTenkiTomorrow(html, baseEpochMs),
  };
}

export function parseTenkiWarn(html) {
  const tbl = html.match(/<table[^>]*class="[^"]*warn-list-table[^"]*"[^>]*>([\s\S]*?)<\/table>/i)?.[1] || '';
  if (!tbl) return 'なし';
  if (/not-announced|発表なし|発表されていません/.test(tbl) && !/warn-kind-entries/.test(tbl)) return 'なし';
  const entries = tbl.match(/<p[^>]*class="[^"]*warn-kind-entries[^"]*"[^>]*>([\s\S]*?)<\/p>/i)?.[1] || '';
  if (!entries) return 'なし';
  const spans = [...entries.matchAll(/<span[^>]*>([\s\S]*?)<\/span>/gi)]
    .map((m) => cleanText(m[1]))
    .filter((s) => s && !/発表なし|なし/.test(s));
  return spans.length ? [...new Set(spans)].join('・') : 'なし';
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  const [r3h, rWarn] = await Promise.all([
    fetch(URL_3H, { headers: { 'User-Agent': 'Mozilla/5.0' } }),
    fetch(URL_WARN, { headers: { 'User-Agent': 'Mozilla/5.0' } }),
  ]);
  if (!r3h.ok) throw new Error(`3h fetch failed: ${r3h.status}`);
  if (!rWarn.ok) throw new Error(`warn fetch failed: ${rWarn.status}`);
  const [h3h, hWarn] = await Promise.all([r3h.text(), rWarn.text()]);
  const weather = parseTenki3h(h3h);
  weather.warning = parseTenkiWarn(hWarn);
  const now = new Date(Date.now() + 9 * 3600000);
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const date = `${now.getUTCFullYear()}.${String(now.getUTCMonth() + 1).padStart(2, '0')}.${String(now.getUTCDate()).padStart(2, '0')}`;
  console.log(JSON.stringify({
    date,
    day: days[now.getUTCDay()],
    updatedAt: `${date.replace(/\./g, '-')}T${String(now.getUTCHours()).padStart(2, '0')}:${String(now.getUTCMinutes()).padStart(2, '0')}:00+09:00`,
    weather,
  }, null, 2));
}
