// Tar emot Stripes besked om betalda order och skickar dem vidare till Stardist.
// Miljövariabler i Vercel: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET,
// och när Stardist lämnat uppgifter om sin order-API: STARDIST_ORDER_URL, STARDIST_API_KEY.
// Webhook i Stripe: https://svenskakulturkanon.se/api/stripe-webhook, händelser:
//   checkout.session.completed, checkout.session.async_payment_succeeded, checkout.session.async_payment_failed.
import crypto from 'node:crypto';
import { tillStardist } from './_stardist.mjs';
import butik from '../butik.json' with { type: 'json' };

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

  const r = await fetch(`https://api.stripe.com/v1/checkout/sessions/${s0.id}?expand[]=line_items.data.price.product`, { headers: { authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`, 'stripe-version': butik.stripe.api_version } });
  const s = await r.json();
  if (!r.ok) { console.error('Stripe', s.error?.type, s.error?.message); return new Response('Kunde inte hämta ordern', { status: 500 }); } // Stripe försöker igen
  const adr = s.collected_information?.shipping_details || s.shipping_details || {};
  const order = {
    ordernummer: s.id.slice(-12).toUpperCase(),
    stripe_session: s.id,
    datum: new Date(s.created * 1000).toISOString(),
    kund: { namn: adr.name || s.customer_details?.name, epost: s.customer_details?.email, telefon: s.customer_details?.phone },
    leveransadress: adr.address,
    frakt: s.metadata?.frakt,
    frakt_belopp: (s.shipping_cost?.amount_total || 0) / 100,
    kod: s.metadata?.kod,
    hamtning: s.metadata?.hamtning,
    rader: s.line_items.data.map(l => ({ artikelnr: l.price.product.metadata?.artikelnr, namn: l.description, antal: l.quantity, pris_inkl_moms: l.amount_total / 100 })),
    totalt_inkl_moms: s.amount_total / 100,
    varav_moms: (s.total_details?.amount_tax || 0) / 100,
    valuta: s.currency,
  };
  console.log('Ny order', JSON.stringify(order));
  if (s.metadata?.hamtning) { console.log(`Hämtas hos ${s.metadata.hamtning} – skickas inte till Stardist`, order.ordernummer); return new Response('ok – hämtning'); }
  try { await tillStardist(order); }
  catch (e) { console.error('Kunde inte skicka till Stardist', e); return new Response('Stardist-fel', { status: 500 }); } // Stripe försöker igen
  return new Response('ok');
}
