// Rum för Kanonkalaset med flera telefoner. Värdskärmen äger spelet; telefonerna läser läget och skickar handlingar.
// Använder samma Upstash Redis som kassan (KV_REST_API_URL/KV_REST_API_TOKEN). Allt raderas automatiskt efter 6 timmar.
//   POST {op:'skapa'}                         → {rum, token}
//   POST {op:'lage', rum, token, lage}        → värden publicerar spelläget
//   GET  ?rum=ABCD&v=12                       → {v, lage} (bara {v} om inget ändrats)
//   POST {op:'gor', rum, id, data}            → en telefon skickar en handling (gå med, svara, buzza …)
//   POST {op:'hamta', rum, token}             → värden hämtar och tömmer handlingarna
const URL_ = () => process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = () => process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const TTL = 6 * 3600, MAX_RUM_PER_DAG = 60, MAX_LAGE = 60000, MAX_HANDLING = 2000;
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

async function redis(...cmds) {
  const r = await fetch(URL_() + '/pipeline', { method: 'POST', headers: { authorization: `Bearer ${TOKEN()}`, 'content-type': 'application/json' }, body: JSON.stringify(cmds) });
  if (!r.ok) throw new Error('Redis ' + r.status);
  return (await r.json()).map(x => { if (x.error) throw new Error(x.error); return x.result; });
}
const BOKST = 'ABCDEFGHJKLMNPRSTUVXYZ'; // utan I, O, Q, W – lätta att läsa högt
const nyttRum = () => Array.from({ length: 4 }, () => BOKST[Math.floor(Math.random() * BOKST.length)]).join('');
const rumOk = r => typeof r === 'string' && /^[A-Z]{4}$/.test(r);
const k = (rum, del) => `kk:js:${rum}:${del}`;

export async function GET(request) {
  if (!URL_()) return json({ error: 'Spelet är inte aktiverat.' }, 503);
  const u = new URL(request.url), rum = (u.searchParams.get('rum') || '').toUpperCase(), v = Number(u.searchParams.get('v') || -1);
  if (!rumOk(rum)) return json({ error: 'Okänt rum.' }, 404);
  try {
    const [ver] = await redis(['GET', k(rum, 'v')]);
    if (ver === null) return json({ error: 'Rummet finns inte längre.' }, 404);
    if (Number(ver) === v) return json({ v });
    const [lage] = await redis(['GET', k(rum, 'lage')]);
    return json({ v: Number(ver), lage: lage ? JSON.parse(lage) : null });
  } catch (e) { console.error('julspel', e.message); return json({ error: 'Spelet svarar inte just nu.' }, 502); }
}

export async function POST(request) {
  if (!URL_()) return json({ error: 'Spelet är inte aktiverat.' }, 503);
  let b; try { b = await request.json(); } catch { return json({ error: 'Ogiltig förfrågan.' }, 400); }
  try {
    if (b.op === 'skapa') {
      const dag = new Date().toISOString().slice(0, 10);
      const [n] = await redis(['INCR', 'kk:js:dag:' + dag], ['EXPIRE', 'kk:js:dag:' + dag, 90000]);
      if (n > MAX_RUM_PER_DAG) return json({ error: 'Max antal spel för i dag är nått. Spela på en telefon i stället.' }, 429);
      for (let i = 0; i < 8; i++) {
        const rum = nyttRum(), token = crypto.randomUUID();
        const [ok] = await redis(['SET', k(rum, 'token'), token, 'NX', 'EX', TTL]);
        if (ok) { await redis(['SET', k(rum, 'v'), 0, 'EX', TTL]); return json({ rum, token }); }
      }
      return json({ error: 'Försök igen.' }, 503);
    }
    const rum = String(b.rum || '').toUpperCase();
    if (!rumOk(rum)) return json({ error: 'Okänt rum.' }, 404);
    if (b.op === 'gor') {
      const s = JSON.stringify({ id: String(b.id || '').slice(0, 40), t: Date.now(), d: b.data ?? null });
      if (s.length > MAX_HANDLING) return json({ error: 'För stort.' }, 413);
      const [finns] = await redis(['EXISTS', k(rum, 'token')]);
      if (!finns) return json({ error: 'Rummet finns inte längre.' }, 404);
      await redis(['RPUSH', k(rum, 'gor'), s], ['EXPIRE', k(rum, 'gor'), TTL], ['LTRIM', k(rum, 'gor'), -300, -1]);
      return json({ ok: true, t: Date.now() });
    }
    const [token] = await redis(['GET', k(rum, 'token')]);
    if (!token || token !== b.token) return json({ error: 'Bara värden kan styra spelet.' }, 403);
    if (b.op === 'lage') {
      const s = JSON.stringify(b.lage ?? null);
      if (s.length > MAX_LAGE) return json({ error: 'För stort.' }, 413);
      const [, v] = await redis(['SET', k(rum, 'lage'), s, 'EX', TTL], ['INCR', k(rum, 'v')], ['EXPIRE', k(rum, 'v'), TTL], ['EXPIRE', k(rum, 'token'), TTL]);
      return json({ v });
    }
    if (b.op === 'hamta') {
      const [lista] = await redis(['LPOP', k(rum, 'gor'), 300]); // atomiskt: hämtar och tar bort i ett steg
      return json({ gor: (lista || []).map(x => JSON.parse(x)) });
    }
    return json({ error: 'Okänd åtgärd.' }, 400);
  } catch (e) { console.error('julspel', e.message); return json({ error: 'Spelet svarar inte just nu.' }, 502); }
}
