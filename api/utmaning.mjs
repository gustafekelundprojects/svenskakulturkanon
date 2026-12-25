// Utmana på distans: alla spelar samma tio frågor när de vill, och servern håller facit och klocka.
// Skydd mot fusk:
//  - Facit finns bara här (_kanondata.json) och skickas först efter att man svarat.
//  - Frågorna lämnas ut en i taget. Nästa fråga går inte att hämta innan den förra är besvarad.
//  - Servern mäter tiden från att frågan lämnades ut. Svar efter tiden ger 0 poäng; att ladda om sidan startar inte om klockan.
//  - Svarsalternativen blandas olika för varje spelare, så "det är B" hjälper ingen annan.
//  - Ett namn per utmaning och en omgång per enhet. Byter man flik under en fråga syns det på topplistan.
// Använder samma Upstash Redis som kassan och julspelet. Allt raderas automatiskt efter 8 dagar.
//   POST {op:'skapa', namn}                    → {id}
//   GET  ?id=ABC234                             → {utmaning, topplista}
//   POST {op:'borja', id, namn, enhet}          → {pid, antal}
//   POST {op:'fraga', id, pid}                  → nästa fråga (utan facit) och kvarvarande tid
//   POST {op:'svara', id, pid, nr, svar, lamnade} → rätt svar, poäng och förklaring
import data from './_kanondata.json' with { type: 'json' };
const URL_ = () => process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = () => process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const TTL = 8 * 86400, GILTIG = 7 * 86400 * 1000, MAX_PER_DAG = 300, MAX_SPELARE = 60;
const FLERVAL = 8, ARTAL = 2, SEK_FLERVAL = 20, SEK_AR = 30, MARGINAL = 1500;
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

async function redis(...cmds) {
  const r = await fetch(URL_() + '/pipeline', { method: 'POST', headers: { authorization: `Bearer ${TOKEN()}`, 'content-type': 'application/json' }, body: JSON.stringify(cmds) });
  if (!r.ok) throw new Error('Redis ' + r.status);
  return (await r.json()).map(x => { if (x.error) throw new Error(x.error); return x.result; });
}
const TECKEN = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const slump = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => TECKEN[b % TECKEN.length]).join('');
const blanda = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const idOk = id => typeof id === 'string' && /^[A-Z2-9]{6}$/.test(id);
const kU = id => `kk:ut:${id}`, kS = id => `kk:ut:${id}:spelare`;
const ren = (t, n) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const nyckelNamn = t => ren(t, 20).toLowerCase();

async function hamtaUtmaning(id) { const [u] = await redis(['GET', kU(id)]); return u ? JSON.parse(u) : null; }
async function hamtaSpelare(id) { const [h] = await redis(['HGETALL', kS(id)]); const o = {}; for (let i = 0; h && i < h.length; i += 2) o[h[i]] = JSON.parse(h[i + 1]); return o; }
const sparaSpelare = (id, pid, s) => redis(['HSET', kS(id), pid, JSON.stringify(s)], ['EXPIRE', kS(id), TTL]);

function topplista(spelare) {
  return Object.values(spelare).map(s => ({ namn: s.namn, poang: s.poang, klar: s.steg >= s.antal, besvarade: s.steg, antal: s.antal, lamnade: s.lamnade || 0, sent: s.sent || 0, tid: s.slutTid ? Math.round((s.slutTid - s.start) / 1000) : null }))
    .sort((a, b) => b.poang - a.poang || (a.tid ?? 1e9) - (b.tid ?? 1e9));
}
// Frågan som den visas för spelaren – utan facit
function visaFraga(u, s) {
  const f = u.fragor[s.steg];
  if (f.t === 'q') { const q = data.quiz[f.i]; return { typ: 'flerval', text: q[0], alt: s.perm.map(i => q[1][i]), sek: SEK_FLERVAL }; }
  const v = data.ar[f.i]; return { typ: 'ar', text: v[0], vem: v[1], sek: SEK_AR };
}

export async function GET(request) {
  if (!URL_()) return json({ error: 'Utmaningar är inte aktiverade.' }, 503);
  const id = (new URL(request.url).searchParams.get('id') || '').toUpperCase();
  if (!idOk(id)) return json({ error: 'Okänd utmaning.' }, 404);
  try {
    const u = await hamtaUtmaning(id); if (!u) return json({ error: 'Utmaningen finns inte längre.' }, 404);
    return json({ utmaning: { id, skapare: u.skapare, antal: u.fragor.length, oppen: Date.now() < u.slut, slut: u.slut }, topplista: topplista(await hamtaSpelare(id)) });
  } catch (e) { console.error('utmaning', e.message); return json({ error: 'Servern svarar inte just nu.' }, 502); }
}

export async function POST(request) {
  if (!URL_()) return json({ error: 'Utmaningar är inte aktiverade.' }, 503);
  let b; try { b = await request.json(); } catch { return json({ error: 'Ogiltig förfrågan.' }, 400); }
  try {
    if (b.op === 'skapa') {
      const namn = ren(b.namn, 20); if (!namn) return json({ error: 'Skriv ditt namn.' }, 400);
      const dag = new Date().toISOString().slice(0, 10);
      const [n] = await redis(['INCR', 'kk:ut:dag:' + dag], ['EXPIRE', 'kk:ut:dag:' + dag, 90000]);
      if (n > MAX_PER_DAG) return json({ error: 'Max antal utmaningar för i dag är nått. Försök i morgon.' }, 429);
      const fragor = blanda(data.quiz.map((_, i) => i)).slice(0, FLERVAL).map(i => ({ t: 'q', i }))
        .concat(blanda(data.ar.map((_, i) => i)).slice(0, ARTAL).map(i => ({ t: 'a', i })));
      // Årtalsfrågorna hamnar på plats 4 och 8 så att det blir variation
      const ordning = [fragor[0], fragor[1], fragor[2], fragor[8], fragor[3], fragor[4], fragor[5], fragor[9], fragor[6], fragor[7]];
      for (let i = 0; i < 6; i++) {
        const id = slump(6);
        const [ok] = await redis(['SET', kU(id), JSON.stringify({ skapare: namn, skapad: Date.now(), slut: Date.now() + GILTIG, fragor: ordning }), 'NX', 'EX', TTL]);
        if (ok) return json({ id });
      }
      return json({ error: 'Försök igen.' }, 503);
    }
    const id = String(b.id || '').toUpperCase(); if (!idOk(id)) return json({ error: 'Okänd utmaning.' }, 404);
    const u = await hamtaUtmaning(id); if (!u) return json({ error: 'Utmaningen finns inte längre.' }, 404);

    if (b.op === 'borja') {
      if (Date.now() > u.slut) return json({ error: 'Utmaningen är avslutad.' }, 410);
      const namn = ren(b.namn, 20), enhet = ren(b.enhet, 40);
      if (!namn) return json({ error: 'Skriv ditt namn.' }, 400);
      if (!enhet) return json({ error: 'Ogiltig förfrågan.' }, 400);
      const sp = await hamtaSpelare(id);
      const minEgen = Object.entries(sp).find(([, s]) => s.enhet === enhet);
      if (minEgen) { const [pid, s] = minEgen; return s.steg >= s.antal ? json({ error: 'Du har redan spelat den här utmaningen.', klar: true }, 409) : json({ pid, antal: s.antal, fortsatter: true }); }
      if (Object.values(sp).some(s => nyckelNamn(s.namn) === nyckelNamn(namn))) return json({ error: 'Namnet är redan taget i den här utmaningen. Välj ett annat.' }, 409);
      if (Object.keys(sp).length >= MAX_SPELARE) return json({ error: 'Utmaningen är full.' }, 409);
      const pid = slump(10);
      await sparaSpelare(id, pid, { namn, enhet, start: Date.now(), steg: 0, antal: u.fragor.length, poang: 0, lamnade: 0, sent: 0, utdelad: null, perm: null, svar: [] });
      return json({ pid, antal: u.fragor.length });
    }

    const pid = ren(b.pid, 12);
    const sp = await hamtaSpelare(id); const s = sp[pid];
    if (!s) return json({ error: 'Okänd spelare.' }, 404);

    if (b.op === 'fraga') {
      if (s.steg >= s.antal) return json({ klar: true, poang: s.poang });
      if (!s.utdelad) { // första gången frågan hämtas startar klockan – en omladdning startar den inte om
        s.utdelad = Date.now();
        s.perm = u.fragor[s.steg].t === 'q' ? blanda([0, 1, 2, 3]) : null;
        await sparaSpelare(id, pid, s);
      }
      const f = visaFraga(u, s);
      return json({ nr: s.steg, antal: s.antal, poang: s.poang, ...f, kvar: Math.max(0, f.sek * 1000 - (Date.now() - s.utdelad)) });
    }

    if (b.op === 'svara') {
      if (s.steg >= s.antal) return json({ klar: true, poang: s.poang });
      if (Number(b.nr) !== s.steg || !s.utdelad) return json({ error: 'Frågan är redan besvarad.' }, 409);
      const [las] = await redis(['SET', `kk:ut:${id}:las:${pid}:${s.steg}`, 1, 'NX', 'EX', 60]); // ett svar per fråga, även vid dubbeltryck
      if (!las) return json({ error: 'Frågan är redan besvarad.' }, 409);
      const f = u.fragor[s.steg], visad = visaFraga(u, s);
      const ms = Date.now() - s.utdelad, forSent = ms > visad.sek * 1000 + MARGINAL;
      const lamnade = Math.min(Math.max(Number(b.lamnade) || 0, 0), 99);
      let p = 0, ratt = false, rattSvar, forklaring, sida, din;
      if (f.t === 'q') {
        const q = data.quiz[f.i], val = Number.isInteger(b.svar) ? s.perm[b.svar] : -1;
        ratt = val === q[2]; din = val >= 0 ? q[1][val] : null;
        if (ratt && !forSent) p = 100 + Math.round(100 * Math.max(0, 1 - ms / (visad.sek * 1000)));
        rattSvar = q[1][q[2]]; forklaring = q[3]; sida = q[4];
      } else {
        const v = data.ar[f.i], g = parseInt(b.svar, 10), diff = isNaN(g) ? null : Math.abs(g - v[2]);
        ratt = diff === 0; din = isNaN(g) ? null : g;
        if (diff !== null && !forSent) p = Math.max(0, 200 - diff * 4);
        rattSvar = v[2]; forklaring = v[4]; sida = v[3];
      }
      s.poang += p; s.svar.push({ p, ms, sent: forSent, lamnade }); s.steg++; s.utdelad = null; s.perm = null;
      if (forSent) s.sent = (s.sent || 0) + 1;
      if (lamnade) s.lamnade = (s.lamnade || 0) + 1;
      if (s.steg >= s.antal) s.slutTid = Date.now();
      await sparaSpelare(id, pid, s);
      return json({ ratt, din, rattSvar, poang: p, total: s.poang, forSent, forklaring, sida, klar: s.steg >= s.antal, sekunder: Math.round(ms / 100) / 10 });
    }
    return json({ error: 'Okänd åtgärd.' }, 400);
  } catch (e) { console.error('utmaning', e.message); return json({ error: 'Servern svarar inte just nu.' }, 502); }
}
