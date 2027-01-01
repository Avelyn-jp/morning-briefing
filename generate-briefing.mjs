import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTenki3h, parseTenkiWarn } from './fetch-weather.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const URL_3H = 'https://tenki.jp/forecast/3/16/4410/13101/3hours.html';
const URL_WARN = 'https://tenki.jp/bousai/warn/3/16/1310100/';
const INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1/interactions';

const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    weatherLead: { type: 'string', description: '天気と服装の1行結論（35〜55字、否定語なし）' },
    news: {
      type: 'object',
      properties: {
        lead: { type: 'string', description: 'ニュース全体の1行結論' },
        groups: {
          type: 'array',
          minItems: 3,
          maxItems: 3,
          items: {
            type: 'object',
            properties: {
              category: { type: 'string' },
              slug: { type: 'string', enum: ['defense', 'ai', 'world'] },
              items: {
                type: 'array',
                minItems: 1,
                maxItems: 2,
                items: {
                  type: 'object',
                  properties: {
                    headline: { type: 'string' },
                    point: { type: 'string' },
                    background: { type: 'string' },
                  },
                  required: ['headline', 'point', 'background'],
                },
              },
            },
            required: ['category', 'slug', 'items'],
          },
        },
      },
      required: ['lead', 'groups'],
    },
    phrase: {
      type: 'object',
      properties: {
        lead: { type: 'string' },
        en: { type: 'string' },
        ja: { type: 'string' },
        scene: { type: 'string' },
        note: { type: 'string' },
      },
      required: ['lead', 'en', 'ja', 'scene', 'note'],
    },
    spark: {
      type: 'object',
      properties: {
        topic: { type: 'string', description: 'history.json に記録する短い見出し（例：1月2日・初夢と睡眠科学）' },
        lead: { type: 'string' },
        body: { type: 'string', description: '必ず215〜285文字の日本語小話（200〜300字厳守）' },
        action: { type: 'string', description: '今日すぐできる小さな楽しみを1行で' },
      },
      required: ['topic', 'lead', 'body', 'action'],
    },
    sources: {
      type: 'array',
      minItems: 2,
      items: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          url: { type: 'string' },
        },
        required: ['label', 'url'],
      },
    },
  },
  required: ['weatherLead', 'news', 'phrase', 'spark', 'sources'],
};

export function extractModelText(interaction) {
  const steps = Array.isArray(interaction?.steps) ? interaction.steps : [];
  for (let i = steps.length - 1; i >= 0; i--) {
    if (steps[i]?.type === 'model_output') {
      const texts = (steps[i].content || [])
        .filter((c) => c?.type === 'text' && typeof c.text === 'string')
        .map((c) => c.text);
      if (texts.length) return texts.join('');
    }
  }
  if (typeof interaction?.output_text === 'string') return interaction.output_text;
  throw new Error('No model_output text found in Gemini Interactions response');
}

export function extractCitations(interaction) {
  const out = [];
  for (const step of interaction?.steps || []) {
    if (step?.type !== 'model_output') continue;
    for (const block of step.content || []) {
      for (const ann of block.annotations || []) {
        if (ann?.type === 'url_citation' && /^https?:\/\//i.test(ann.url || '')) {
          out.push({ label: ann.title || new URL(ann.url).hostname, url: ann.url });
        }
      }
    }
  }
  return out;
}

export function validateGenerated(gen, history) {
  const errors = [];
  const sparkLen = [...String(gen?.spark?.body || '')].length;
  if (sparkLen < 200 || sparkLen > 300) {
    errors.push(`spark.body length is ${sparkLen}, must be 200-300 characters`);
  }
  if (/いらない|該当なし|不要/.test(gen?.weatherLead || '')) {
    errors.push('weatherLead contains forbidden negative word');
  }
  const phrases = new Set(history?.phrases || []);
  const sparks = new Set(history?.sparks || []);
  if (phrases.has(gen?.phrase?.en)) errors.push(`duplicate phrase: ${gen.phrase.en}`);
  if (sparks.has(gen?.spark?.topic)) errors.push(`duplicate spark topic: ${gen.spark.topic}`);
  if (!Array.isArray(gen?.news?.groups) || gen.news.groups.length !== 3) {
    errors.push('news.groups must have exactly 3 categories');
  }
  return errors;
}

export function buildBriefingPayload({ date, day, updatedAt, weather, gen, citations = [] }) {
  const baseSources = [
    { label: 'tenki.jp（千代田区 3時間天気）', url: URL_3H },
    { label: 'tenki.jp（千代田区 警報・注意報）', url: URL_WARN },
  ];
  const seen = new Set(baseSources.map((s) => s.url));
  const mergedSources = [...baseSources];
  for (const s of [...(gen.sources || []), ...citations]) {
    if (!s?.url || !/^https?:\/\//i.test(s.url) || seen.has(s.url)) continue;
    seen.add(s.url);
    mergedSources.push({ label: String(s.label || s.url).slice(0, 40), url: s.url });
    if (mergedSources.length >= 9) break;
  }

  return {
    date,
    day,
    updatedAt,
    weather: {
      location: weather.location,
      lead: gen.weatherLead,
      mood: weather.mood,
      slots: weather.slots,
      outfit: weather.outfit,
      outfitNote: weather.outfitNote,
      rainGear: weather.rainGear,
      warning: weather.warning,
      tomorrow: weather.tomorrow || null,
    },
    news: gen.news,
    phrase: gen.phrase,
    spark: {
      lead: gen.spark.lead,
      body: gen.spark.body,
      action: gen.spark.action,
    },
    sources: mergedSources,
  };
}

function jstNowInfo() {
  const now = new Date(Date.now() + 9 * 3600000);
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const hh = String(now.getUTCHours()).padStart(2, '0');
  const mm = String(now.getUTCMinutes()).padStart(2, '0');
  return {
    date: `${y}.${m}.${d}`,
    day: days[now.getUTCDay()],
    updatedAt: `${y}-${m}-${d}T${hh}:${mm}:00+09:00`,
    jpDate: `${y}年${Number(m)}月${Number(d)}日（${'日月火水木金土'[now.getUTCDay()]}）`,
  };
}

async function fetchWeather() {
  const [r3h, rWarn] = await Promise.all([
    fetch(URL_3H, { headers: { 'User-Agent': 'Mozilla/5.0' } }),
    fetch(URL_WARN, { headers: { 'User-Agent': 'Mozilla/5.0' } }),
  ]);
  if (!r3h.ok) throw new Error(`tenki 3h failed: ${r3h.status}`);
  if (!rWarn.ok) throw new Error(`tenki warn failed: ${rWarn.status}`);
  const weather = parseTenki3h(await r3h.text());
  weather.warning = parseTenkiWarn(await rWarn.text());
  return weather;
}

async function callGemini({ apiKey, model, prompt }) {
  const res = await fetch(INTERACTIONS_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      model,
      input: prompt,
      store: false,
      tools: [{ type: 'google_search' }],
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: RESPONSE_SCHEMA,
      },
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Gemini API HTTP ${res.status}: ${body.slice(0, 400)}`);
  }
  return res.json();
}

function buildPrompt({ info, weather, history, retryNote }) {
  return [
    `今日は ${info.jpDate}（${info.date} ${info.day}）です。日本のスマホ向け朝刊「Morning Briefing」の内容をすべて自然な日本語で JSON 出力してください。`,
    '',
    '【確定済みの市ヶ谷・千代田区の気象実データ（変更禁止）】',
    JSON.stringify(weather),
    '',
    '【必須ルール】',
    '1. weatherLead: 上記の気象実データだけを根拠に、今日の天気・気温・風の1行結論（35〜55字）。「いらない」「不要」「該当なし」は使わない。',
    '2. news: 必ず Google 検索を使い、公開日時が過去24時間以内の最新ニュースだけを採用する（創作禁止）。NHKニュース、防衛省（mod.go.jp）、ロイター日本語版、ITmedia を中心に選ぶ。',
    '   - groups は次の3カテゴリ固定・順番固定（各1〜2本）：',
    '     1) category: "防衛・自衛隊・国内防衛産業", slug: "defense"',
    '     2) category: "AI・データテック", slug: "ai"',
    '     3) category: "国内外の主要ニュース", slug: "world"',
    '   - 各記事は headline（簡潔な太字見出し）・point（要点）・background（背景）を要約・言い換えで短く書く。',
    '3. phrase: 初級の英語フレーズ1つ（en）と日本語訳（ja）、lead、scene（使う場面）、note（ひとこと解説）。次の過去履歴と絶対にかぶらないこと：',
    `   過去フレーズ: ${JSON.stringify(history.phrases.slice(0, 90))}`,
    '4. spark: 読み終えて「今日は良くなりそう」「わくわくする」と気持ちが上がる小話。',
    '   - 科学・行動心理学・進化心理学・歴史の意外なエピソード・季節や身近なものの豆知識など。説教臭さや自己啓発調は避ける。',
    '   - body は【必ず220〜280文字】（200〜300字の範囲厳守）。',
    '   - action は今日すぐできる小さな楽しみを1行で。',
    '   - 次の過去履歴のテーマと絶対にかぶらないこと：',
    `   過去テーマ: ${JSON.stringify(history.sparks.slice(0, 90))}`,
    '5. sources: ニュースや小話で参照した実在する https:// URL と媒体名。',
    retryNote ? `\n【前回出力の修正指示】\n${retryNote}` : '',
  ].join('\n');
}

async function main() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY is required');
  const model = process.env.GEMINI_MODEL || 'gemini-helium';

  const historyPath = path.join(root, 'history.json');
  const history = fs.existsSync(historyPath)
    ? JSON.parse(fs.readFileSync(historyPath, 'utf8'))
    : { phrases: [], sparks: [] };

  const info = jstNowInfo();
  const weather = await fetchWeather();

  let gen = null;
  let citations = [];
  let retryNote = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    const interaction = await callGemini({
      apiKey,
      model,
      prompt: buildPrompt({ info, weather, history, retryNote }),
    });
    const text = extractModelText(interaction);
    gen = JSON.parse(text);
    citations = extractCitations(interaction);
    const errors = validateGenerated(gen, history);
    if (!errors.length) break;
    if (attempt === 2) throw new Error(`Validation failed after retry: ${errors.join('; ')}`);
    retryNote = `次の問題を必ず修正してください: ${errors.join(' / ')}`;
  }

  const briefing = buildBriefingPayload({
    date: info.date,
    day: info.day,
    updatedAt: info.updatedAt,
    weather,
    gen,
    citations,
  });

  const nextHistory = {
    phrases: [gen.phrase.en, ...history.phrases.filter((p) => p !== gen.phrase.en)].slice(0, 90),
    sparks: [gen.spark.topic, ...history.sparks.filter((s) => s !== gen.spark.topic)].slice(0, 90),
  };

  fs.writeFileSync(path.join(root, 'briefing.json'), JSON.stringify(briefing, null, 2) + '\n', 'utf8');
  fs.writeFileSync(historyPath, JSON.stringify(nextHistory, null, 2) + '\n', 'utf8');
  console.log(`Generated briefing.json (${info.date} ${info.day}, phrase="${gen.phrase.en}", sparkLen=${[...gen.spark.body].length})`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
