// 수면 트래커 ↔ 노션 DB 중계 서버 (Cloudflare Worker)
// 설정할 비밀 값(Settings → Variables and Secrets):
//   NOTION_TOKEN  노션 통합 토큰 (secret_... 또는 ntn_...)
//   TRACKER_KEY   위젯에서 입력할 비밀번호 (아무 문자열)
// 선택: DATABASE_ID (기본값: 수면 기록 DB), ALLOW_ORIGIN (기본값: *)

const DEFAULT_DB = '4321d642b35c8178a337d753a645134d';
const NV = '2022-06-28';

export default {
  async fetch(req, env) {
    const cors = {
      'Access-Control-Allow-Origin': env.ALLOW_ORIGIN || '*',
      'Access-Control-Allow-Methods': 'GET,PUT,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'content-type,x-tracker-key',
      'Access-Control-Max-Age': '86400',
    };
    const json = (body, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { ...cors, 'content-type': 'application/json; charset=utf-8' } });

    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (!env.NOTION_TOKEN || !env.TRACKER_KEY) return json({ error: 'server_not_configured' }, 500);
    if (req.headers.get('x-tracker-key') !== env.TRACKER_KEY) return json({ error: 'bad_key' }, 401);

    const url = new URL(req.url);
    const db = env.DATABASE_ID || DEFAULT_DB;
    const notion = async (path, method = 'GET', body) => {
      const r = await fetch('https://api.notion.com/v1' + path, {
        method,
        headers: { Authorization: 'Bearer ' + env.NOTION_TOKEN, 'Notion-Version': NV, 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await r.json();
      if (!r.ok) throw Object.assign(new Error(data.message || 'notion_error'), { status: r.status });
      return data;
    };
    const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

    try {
      // GET /entries?from=2026-12-01&to=2027-01-01
      if (req.method === 'GET' && url.pathname === '/entries') {
        const from = url.searchParams.get('from'), to = url.searchParams.get('to');
        if (!isDate(from) || !isDate(to)) return json({ error: 'bad_range' }, 400);
        const entries = {};
        let cursor;
        do {
          const res = await notion(`/databases/${db}/query`, 'POST', {
            filter: { and: [{ property: '날짜', date: { on_or_after: from } }, { property: '날짜', date: { before: to } }] },
            sorts: [{ timestamp: 'last_edited_time', direction: 'ascending' }],
            page_size: 100,
            start_cursor: cursor,
          });
          for (const p of res.results) {
            const e = fromPage(p);
            if (e) entries[e.date] = e.entry; // 같은 날짜가 여러 개면 마지막 수정본
          }
          cursor = res.has_more ? res.next_cursor : undefined;
        } while (cursor);
        return json({ entries });
      }

      // PUT /entries/2026-12-09  { segs:[["23:30","07:10"]], deep:4, wake:3, memo:"" }
      // DELETE /entries/2026-12-09
      const m = url.pathname.match(/^\/entries\/(\d{4}-\d{2}-\d{2})$/);
      if (m && (req.method === 'PUT' || req.method === 'DELETE')) {
        const date = m[1];
        const found = await notion(`/databases/${db}/query`, 'POST', {
          filter: { property: '날짜', date: { equals: date } }, page_size: 10,
        });
        if (req.method === 'DELETE') {
          for (const p of found.results) await notion(`/pages/${p.id}`, 'PATCH', { archived: true });
          return json({ ok: true });
        }
        const b = await req.json();
        const props = toProps(date, b);
        if (found.results.length) {
          const [first, ...rest] = found.results;
          await notion(`/pages/${first.id}`, 'PATCH', { properties: props });
          for (const p of rest) await notion(`/pages/${p.id}`, 'PATCH', { archived: true });
        } else {
          await notion('/pages', 'POST', { parent: { database_id: db }, properties: props });
        }
        return json({ ok: true });
      }

      return json({ error: 'not_found' }, 404);
    } catch (e) {
      return json({ error: e.message || 'error' }, e.status && e.status < 500 ? 502 : 500);
    }
  },
};

const pad = n => String(n).padStart(2, '0');
const text = rt => (rt || []).map(t => t.plain_text).join('');
const score = v => (Number.isInteger(v) && v >= 1 && v <= 5 ? v : 0);

function parseSegs(s) {
  const out = [];
  const re = /(\d{1,2}):?(\d{2})\s*[-~–—]\s*(\d{1,2}):?(\d{2})/g;
  let m;
  while ((m = re.exec(s || ''))) {
    const a = `${pad(+m[1] % 24)}:${m[2]}`, b = `${pad(+m[3] % 24)}:${m[4]}`;
    if (a !== b) out.push([a, b]);
  }
  return out;
}

function fromPage(p) {
  const pr = p.properties || {};
  const date = pr['날짜']?.date?.start?.slice(0, 10);
  if (!date) return null;
  return {
    date,
    entry: {
      segs: parseSegs(text(pr['수면 구간']?.rich_text)),
      deep: score(pr['숙면']?.number),
      wake: score(pr['기상 컨디션']?.number),
      memo: text(pr['메모']?.rich_text).slice(0, 20),
    },
  };
}

function toProps(date, b) {
  const segs = (Array.isArray(b.segs) ? b.segs : [])
    .filter(s => Array.isArray(s) && /^\d{2}:\d{2}$/.test(s[0]) && /^\d{2}:\d{2}$/.test(s[1]));
  const [, mo, d] = date.split('-');
  const rt = s => (s ? [{ type: 'text', text: { content: s } }] : []);
  return {
    '이름': { title: rt(`${+mo}월 ${+d}일`) },
    '날짜': { date: { start: date } },
    '수면 구간': { rich_text: rt(segs.map(s => s.join('-')).join(', ')) },
    '숙면': { number: score(b.deep) || null },
    '기상 컨디션': { number: score(b.wake) || null },
    '메모': { rich_text: rt(String(b.memo || '').trim().slice(0, 20)) },
  };
}
