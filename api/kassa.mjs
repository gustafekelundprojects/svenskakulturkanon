// Kassa för direktförsäljning (svenskakulturkanon.se/kassa): kvitton för böcker som säljs och lämnas över direkt.
// Miljövariabler i Vercel:
//   KASSA_PIN – PIN-kod för att använda kassan (minst 6 siffror).
//   KV_REST_API_URL + KV_REST_API_TOKEN – sätts automatiskt när Upstash Redis kopplas till projektet
//   (Vercel → Storage → Upstash for Redis). UPSTASH_REDIS_REST_URL/TOKEN fungerar också.
// CORS öppet så att orderlistan på Mac minin (lokal fil) kan läsa kvittona. Allt kräver ändå PIN-koden.
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, x-kassa-pin', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-max-age': '86400' };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...CORS } });
export function OPTIONS() { return new Response(null, { status: 204, headers: CORS }); }
const URL_ = () => process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = () => process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const SALJARE = { G: 'Gustaf Ekelund', A: 'Agneta Norlin' };
const BETALSATT = ['Swish', 'Kontant'];
const INST_FALT = ['bolag', 'orgnr', 'momsnr', 'adress', 'kontakt', 'swnr'];

async function redis(...cmds) {
  const res = await fetch(URL_() + '/pipeline', {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN()}`, 'content-type': 'application/json' },
    body: JSON.stringify(cmds),
  });
  if (!res.ok) throw new Error('Redis ' + res.status);
  const out = await res.json();
  const fel = out.find(r => r.error);
  if (fel) throw new Error('Redis ' + fel.error);
  return out.map(r => r.result);
}

function lika(a, b) { // jämförelse i konstant tid
  a = String(a || ''); b = String(b || '');
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}

async function behorig(request) {
  const ip = (request.headers.get('x-forwarded-for') || 'okand').split(',')[0].trim();
  const nyckel = 'kk:fel:' + ip;
  const [fel] = await redis(['GET', nyckel]);
  if (Number(fel) >= 8) return json({ error: 'För många felaktiga försök. Vänta 15 minuter.' }, 429);
  if (!lika(request.headers.get('x-kassa-pin'), process.env.KASSA_PIN)) {
    await redis(['INCR', nyckel], ['EXPIRE', nyckel, 900]);
    return json({ error: 'Fel PIN-kod.' }, 401);
  }
  return null;
}

const text = (v, max = 120) => String(v ?? '').trim().slice(0, max);
const moms = t => Math.round(t * 6 / 106 * 100) / 100;

function stockholmTid(d) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
    .formatToParts(d).map(x => [x.type, x.value]));
  return { datum: `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`, yy: p.year.slice(2) };
}

async function hamta() {
  const [lista, inst] = await redis(['HVALS', 'kk:kvitton'], ['GET', 'kk:inst']);
  return { kvitton: (lista || []).map(s => JSON.parse(s)).sort((a, b) => b.ts - a.ts), inst: inst ? JSON.parse(inst) : null };
}

export async function GET(request) {
  if (!process.env.KASSA_PIN || !URL_() || !TOKEN()) return json({ error: 'Kassan är inte aktiverad än.' }, 503);
  try {
    const nej = await behorig(request); if (nej) return nej;
    return json(await hamta());
  } catch (e) { console.error('kassa', e.message); return json({ error: 'Kassan svarar inte just nu.' }, 502); }
}

export async function POST(request) {
  if (!process.env.KASSA_PIN || !URL_() || !TOKEN()) return json({ error: 'Kassan är inte aktiverad än.' }, 503);
  let body; try { body = await request.json(); } catch { return json({ error: 'Ogiltig förfrågan.' }, 400); }
  try {
    const nej = await behorig(request); if (nej) return nej;

    if (body.action === 'skapa') {
      const s = body.saljare in SALJARE ? body.saljare : null;
      const antal = Math.floor(Number(body.antal));
      const pris = Math.round(Number(body.pris) * 100) / 100;
      const betalsatt = BETALSATT.includes(body.betalsatt) ? body.betalsatt : null;
      if (!s || !(antal >= 1 && antal <= 100) || !(pris > 0 && pris <= 10000) || !betalsatt) return json({ error: 'Kontrollera antal, pris och betalsätt.' }, 400);
      const nu = new Date(), { datum, yy } = stockholmTid(nu);
      const [lop] = await redis(['INCR', `kk:lopnr:${s}-${yy}`]);
      const total = Math.round(antal * pris * 100) / 100;
      const k = {
        nr: `${s}-${yy}-${String(lop).padStart(3, '0')}`, datum, ts: nu.getTime(), saljare: SALJARE[s],
        namn: text(body.namn), epost: text(body.epost), mobil: text(body.mobil, 30), ref: text(body.ref, 60),
        antal, pris, total, moms: moms(total), betalsatt, makulerad: false,
      };
      await redis(['HSET', 'kk:kvitton', k.nr, JSON.stringify(k)]);
      return json({ kvitto: k });
    }

    if (body.action === 'makulera') {
      const nr = text(body.nr, 20);
      const [s] = await redis(['HGET', 'kk:kvitton', nr]);
      if (!s) return json({ error: 'Kvittot finns inte.' }, 404);
      const k = { ...JSON.parse(s), makulerad: true, makulerat: stockholmTid(new Date()).datum };
      await redis(['HSET', 'kk:kvitton', nr, JSON.stringify(k)]);
      return json({ kvitto: k });
    }

    if (body.action === 'inst') {
      const inst = Object.fromEntries(INST_FALT.map(f => [f, text(body.inst?.[f], 160)]));
      await redis(['SET', 'kk:inst', JSON.stringify(inst)]);
      return json({ inst });
    }

    return json({ error: 'Okänd åtgärd.' }, 400);
  } catch (e) { console.error('kassa', e.message); return json({ error: 'Kassan svarar inte just nu.' }, 502); }
}
