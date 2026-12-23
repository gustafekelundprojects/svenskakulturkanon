// Tar emot Stripes besked om betalda order och skickar dem vidare till Stardist.
// Miljövariabler i Vercel: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET,
// samt STARDIST_API_USER/STARDIST_API_PASS (se _stardist.mjs).
// Webhook i Stripe: https://svenskakulturkanon.se/api/stripe-webhook, händelser:
//   checkout.session.completed, checkout.session.async_payment_succeeded, checkout.session.async_payment_failed.
import crypto from 'node:crypto';
import { tillStardist } from './_stardist.mjs';
import { hamtaOrder } from './_order.mjs';

function verifiera(raw, header, secret) {
  const delar = Object.fromEntries((header || '').split(',').map(x => x.split('=')));
  const t = delar.t, v1 = (header || '').split(',').filter(x => x.startsWith('v1=')).map(x => x.slice(3));
  if (!t || !v1.length) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const vantat = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  return v1.some(s => s.length === vantat.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(vantat)));
}

export async function POST(request) {
  const raw = await request.text();
  if (!verifiera(raw, request.headers.get('stripe-signature'), process.env.STRIPE_WEBHOOK_SECRET || '')) return new Response('Ogiltig signatur', { status: 400 });
  const event = JSON.parse(raw);
  if (event.type === 'checkout.session.async_payment_failed') { console.warn('Betalning misslyckades', event.data.object.id); return new Response('ok'); }
  if (event.type !== 'checkout.session.completed' && event.type !== 'checkout.session.async_payment_succeeded') return new Response('ok');
  const s0 = event.data.object;
  if (s0.payment_status !== 'paid') return new Response('ok – väntar på betalning');

  let order;
  try { order = await hamtaOrder(s0.id); }
  catch (e) { console.error(e.message); return new Response('Kunde inte hämta ordern från Stripe: ' + e.message, { status: 500 }); } // Stripe försöker igen
  console.log('Ny order', JSON.stringify(order));
  if (order.hamtning) { console.log(`Hämtas hos ${order.hamtning} – skickas inte till Stardist`, order.ordernummer); return new Response('ok – hämtning'); }
  try { await tillStardist(order); }
  catch (e) { console.error('Kunde inte skicka till Stardist', e); return new Response('Stardist-fel: ' + String(e.message).slice(0, 600), { status: 500 }); } // Stripe försöker igen; felet syns i Stripes webhooklogg
  return new Response('ok');
}
