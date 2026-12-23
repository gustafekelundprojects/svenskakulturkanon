// Skickar betalda webbordrar som inte kommit fram till Stardist (t.ex. när Stripe slutat försöka igen).
// Skyddas med samma PIN-kod som kassan (KASSA_PIN). Anropas från orderlistan på Mac minin.
//   GET  → visar inställningarna (utan hemligheter)
//   POST { dagar: 7, skicka: false } → provkörning: listar vad som skulle skickas
//   POST { dagar: 7, skicka: true }  → skickar. Order som redan finns hos Stardist hoppas över.
import { stripeGet, hamtaOrder } from './_order.mjs';
import { tillStardist } from './_stardist.mjs';
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, x-kassa-pin', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...CORS } });
export function OPTIONS() { return new Response(null, { status: 204, headers: CORS }); }
const behorig = (req) => process.env.KASSA_PIN && req.headers.get('x-kassa-pin') === process.env.KASSA_PIN;
const status = () => ({ stardistKonfigurerat: !!(process.env.STARDIST_API_USER && process.env.STARDIST_API_PASS), testlage: process.env.STARDIST_TEST === 'true' });

export async function GET(request) {
  if (!behorig(request)) return json({ error: 'Fel PIN-kod.' }, 401);
  return json(status());
}
export async function POST(request) {
  if (!behorig(request)) return json({ error: 'Fel PIN-kod.' }, 401);
  let body = {}; try { body = await request.json(); } catch {}
  const dagar = Math.min(Math.max(Number(body.dagar) || 7, 1), 30), skicka = body.skicka === true;
  const fran = Math.floor(Date.now() / 1000) - dagar * 86400;
  const sessioner = [];
  let after = '';
  for (let i = 0; i < 10; i++) {
    const p = await stripeGet(`/checkout/sessions?status=complete&limit=100&created[gte]=${fran}${after ? '&starting_after=' + after : ''}`);
    sessioner.push(...p.data.filter(s => s.payment_status === 'paid'));
    if (!p.has_more) break; after = p.data[p.data.length - 1].id;
  }
  const resultat = [];
  for (const s of sessioner) {
    const rad = { ordernummer: s.id.slice(-12).toUpperCase(), datum: new Date(s.created * 1000).toISOString().slice(0, 16).replace('T', ' '), namn: s.customer_details?.name || '', belopp: s.amount_total / 100 };
    if (s.metadata?.hamtning) { resultat.push({ ...rad, status: 'hämtning – skickas inte' }); continue; }
    if (!skicka) { resultat.push({ ...rad, status: 'skulle skickas (om den inte redan finns hos Stardist)' }); continue; }
    try {
      const r = await tillStardist(await hamtaOrder(s.id));
      resultat.push({ ...rad, status: r?.fannsRedan ? 'fanns redan hos Stardist' : r?.skickad ? 'skickad' : 'Stardist ej konfigurerat', stardistOrdernr: r?.stardistOrdernr ?? null });
    } catch (e) { resultat.push({ ...rad, status: 'fel', fel: String(e.message).slice(0, 300) }); }
  }
  return json({ ...status(), dagar, skickat: skicka, antal: resultat.length, resultat });
}
