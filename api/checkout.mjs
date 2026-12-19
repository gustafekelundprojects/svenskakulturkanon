// Skapar en Stripe Checkout-session för en beställning från svenskakulturkanon.se/bestall.
// Miljövariabler i Vercel:
//   STRIPE_SECRET_KEY  – helst en begränsad nyckel (rk_…): Checkout Sessions = Write, Products = Read.
//   STRIPE_AUTOMATIC_TAX=true – momsen räknas av Stripe Tax (kräver registrering för Sverige i Dashboard → Tax).
//   STRIPE_TAX_RATE_BOOK – reserv om Stripe Tax inte används: id för en fast skattesats 6 % inklusive (txr_…).
//   SITE_URL (valfritt).
// Betalsätt (kort, Klarna, Swish) slås på i Stripe: Settings → Payment methods. Ange aldrig payment_method_types här.
import butik from '../butik.json' with { type: 'json' };
import { hittaKod } from './_koder.mjs';

const SITE = process.env.SITE_URL || 'https://svenskakulturkanon.se';
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

export async function POST(request) {
  if (!process.env.STRIPE_SECRET_KEY) return json({ error: 'Kassan är inte aktiverad än.' }, 503);
  let body; try { body = await request.json(); } catch { return json({ error: 'Ogiltig beställning.' }, 400); }

  const items = Object.entries(body.items || {})
    .map(([id, q]) => [id, Math.floor(Number(q))])
    .filter(([id, q]) => butik.produkter[id] && q > 0);
  const antal = items.reduce((s, [, q]) => s + q, 0);
  if (!antal) return json({ error: 'Varukorgen är tom.' }, 400);
  if (antal > butik.max_antal_per_order) return json({ error: `Beställ högst ${butik.max_antal_per_order} böcker här. Större beställningar: svenskakulturkanon.se/foretagsgava` }, 400);
  const kod = body.kod ? hittaKod(body.kod) : null;
  if (body.kod && !kod) return json({ error: 'Koden gäller inte.' }, 400);
  const hamtning = !!kod; // kodköp hämtas alltid hos personen koden tillhör, ingen frakt
  const fraktId = butik.frakt[body.ship] ? body.ship : 'ombud';
  const fri = antal >= butik.fri_frakt_fran_antal;
  const autoTax = process.env.STRIPE_AUTOMATIC_TAX === 'true';

  const p = new URLSearchParams();
  p.set('mode', 'payment');
  p.set('integration_identifier', butik.stripe.integration_identifier);
  if (autoTax) p.set('automatic_tax[enabled]', 'true');
  p.set('locale', 'sv');
  p.set('currency', butik.valuta);
  p.set('success_url', `${SITE}/tack?order={CHECKOUT_SESSION_ID}`);
  p.set('cancel_url', `${SITE}/bestall`);
  p.set('phone_number_collection[enabled]', 'true');
  p.set('billing_address_collection', 'auto');
  if (!hamtning) butik.lander.forEach((l, i) => p.set(`shipping_address_collection[allowed_countries][${i}]`, l));
  p.set('custom_text[submit][message]', hamtning
    ? `${kod.hamtning}. Ni bestämmer tid tillsammans. Kvitto skickas via e-post.`
    : 'Boken skickas från den 21 december 2026 och levereras inom 1–3 arbetsdagar. Du får en orderbekräftelse via e-post.');
  items.forEach(([id, q], i) => {
    const pr = butik.produkter[id];
    p.set(`line_items[${i}][quantity]`, String(q));
    p.set(`line_items[${i}][price_data][currency]`, butik.valuta);
    p.set(`line_items[${i}][price_data][unit_amount]`, String((kod ? kod.pris : pr.pris) * 100));
    p.set(`line_items[${i}][price_data][product_data][name]`, pr.namn);
    p.set(`line_items[${i}][price_data][product_data][description]`, pr.beskrivning);
    p.set(`line_items[${i}][price_data][product_data][metadata][artikelnr]`, pr.artikelnr);
    if (autoTax) {
      p.set(`line_items[${i}][price_data][product_data][tax_code]`, butik.stripe.tax_code_bok);
      p.set(`line_items[${i}][price_data][tax_behavior]`, 'inclusive'); // priserna på sajten är inklusive moms
    } else if (process.env.STRIPE_TAX_RATE_BOOK) p.set(`line_items[${i}][tax_rates][0]`, process.env.STRIPE_TAX_RATE_BOOK);
  });
  const fr = butik.frakt[fraktId];
  p.set('shipping_options[0][shipping_rate_data][type]', 'fixed_amount');
  p.set('shipping_options[0][shipping_rate_data][display_name]', hamtning ? kod.hamtning : (fri ? `${fr.namn} – fri frakt` : fr.namn));
  p.set('shipping_options[0][shipping_rate_data][fixed_amount][amount]', String(hamtning || fri ? 0 : fr.pris * 100));
  p.set('shipping_options[0][shipping_rate_data][fixed_amount][currency]', butik.valuta);
  p.set('shipping_options[0][shipping_rate_data][metadata][frakt]', hamtning ? 'hamtning' : fraktId);
  if (autoTax) { // frakt följer bokens momssats när den säljs tillsammans med boken
    p.set('shipping_options[0][shipping_rate_data][tax_behavior]', 'inclusive');
    p.set('shipping_options[0][shipping_rate_data][tax_code]', butik.stripe.tax_code_frakt);
  }
  p.set('metadata[frakt]', hamtning ? 'hamtning' : fraktId);
  if (kod) p.set('metadata[kod]', kod.namn);
  if (hamtning) p.set('metadata[hamtning]', kod.namn);
  p.set('metadata[kalla]', 'svenskakulturkanon.se');
  p.set('payment_intent_data[description]', 'Svenska Kulturkanon – webborder');

  const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: { authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`, 'content-type': 'application/x-www-form-urlencoded', 'stripe-version': butik.stripe.api_version },
    body: p,
  });
  const s = await res.json();
  if (!res.ok) { console.error('Stripe', s.error?.type, s.error?.code, s.error?.message); return json({ error: 'Kassan kunde inte öppnas. Försök igen om en stund.' }, 502); }
  return json({ url: s.url });
}
