// Kontrollerar en personlig kod från varukorgen och svarar med pris och hämtningsalternativ.
import { hittaKod, kodStatus } from './_koder.mjs';
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export async function POST(request) {
  let body; try { body = await request.json(); } catch { return json({ error: 'Ogiltig förfrågan.' }, 400); }
  const k = hittaKod(body.kod);
  if (!k) return json({ error: 'Koden gäller inte.' }, 404);
  return json({ ok: true, pris: k.pris, hamtning: k.hamtning });
}

// GET /api/kod visar bara om koderna gick att läsa och hur många de är.
export function GET() { return json(kodStatus()); }
