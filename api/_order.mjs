// Hämtar en betald Checkout Session från Stripe och gör om den till en order för Stardist.
// Används av webhooken och av omsändningen (stardist-synk).
import butik from '../butik.json' with { type: 'json' };
const STRIPE = 'https://api.stripe.com/v1';
export const stripeGet = async (path) => {
  const r = await fetch(STRIPE + path, { headers: { authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`, 'stripe-version': butik.stripe.api_version } });
  const j = await r.json();
  if (!r.ok) throw new Error(`Stripe ${r.status}: ${j.error?.message || ''}`);
  return j;
};
export function tillOrder(s) {
  const adr = s.collected_information?.shipping_details || s.shipping_details || {};
  return {
    ordernummer: s.id.slice(-12).toUpperCase(),
    stripe_session: s.id,
    datum: new Date(s.created * 1000).toISOString(),
    kund: { namn: adr.name || s.customer_details?.name, epost: s.customer_details?.email, telefon: s.customer_details?.phone },
    leveransadress: adr.address,
    frakt: s.metadata?.frakt,
    frakt_belopp: (s.shipping_cost?.amount_total || 0) / 100,
    kod: s.metadata?.kod,
    hamtning: s.metadata?.hamtning,
    rader: s.line_items.data.map(l => ({ artikelnr: l.price?.product?.metadata?.artikelnr, namn: l.description, antal: l.quantity, pris_inkl_moms: l.amount_total / 100 })),
    totalt_inkl_moms: s.amount_total / 100,
    varav_moms: (s.total_details?.amount_tax || 0) / 100,
    valuta: s.currency,
  };
}
export const hamtaOrder = async (id) => tillOrder(await stripeGet(`/checkout/sessions/${id}?expand[]=line_items.data.price.product`));
