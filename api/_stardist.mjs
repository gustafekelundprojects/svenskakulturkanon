// Skickar en betald webborder till Stardist via Stardist API (POST /v2/Orders/Place).
// API-nyckel skapas i Report: Order → Stardist API → Skapa ny API nyckel.
// Miljövariabler i Vercel:
//   STARDIST_API_USER, STARDIST_API_PASS – användarnamn och lösenord för API-nyckeln
//   STARDIST_TEST=true                    – skicka som testorder (tas bort av Stardist, skickas aldrig)
//   STARDIST_SHIP_OMBUD, STARDIST_SHIP_HEM – valfritt: shippingMethodId för respektive val i kassan.
//                                            Standard: ombud 1100 (PostNord MyPack Collect), hem 1101 (MyPack Home).
// Saknas nyckeln loggas ordern bara, och den läggs in manuellt i Report.
const API = 'https://api.sdist.se/v2';

export function stardistOrder(order) {
  const adr = order.leveransadress || {};
  const party = {
    name: order.kund.namn,
    address1: adr.line1 || '',
    address2: adr.line2 || undefined,
    postCode: (adr.postal_code || '').replace(/\s/g, ''),
    city: adr.city || '',
    countryCode: adr.country || 'SE',
    email: order.kund.epost || undefined,
    mobile: order.kund.telefon || undefined,
  };
  const frakt = order.frakt_belopp || 0;
  const rader = order.rader.map((r, i) => ({
    lineType: 1,
    ean: (r.artikelnr || '9789199219103').replace(/\D/g, '').slice(0, 13),
    orderQuantity: r.antal,
    price: r.antal ? Math.round((r.pris_inkl_moms / r.antal) * 100) / 100 : 0,
    vatPercent: 6,
    description: r.namn,
    externalOrderLineNumber: i + 1, // måste vara ett heltal (int32) enligt Stardists API
  }));
  if (frakt > 0) rader.push({ lineType: 2, orderQuantity: 1, price: frakt, vatPercent: 6, description: 'Frakt', externalOrderLineNumber: rader.length + 1 });
  const ship = order.frakt === 'hem' ? (process.env.STARDIST_SHIP_HEM || 1101) : (process.env.STARDIST_SHIP_OMBUD || 1100);
  const body = {
    isTest: process.env.STARDIST_TEST === 'true',
    externalOrderId: order.ordernummer,
    customerTypeId: 1,          // konsument
    grossPrices: true,          // priser inklusive moms
    currencyCode: 'SEK',
    // paymentTermsId utelämnas: ordern är redan betald via Stripe (externt betald)
    buyerParty: party,
    orderLines: rader,
  };
  if (ship) body.shippingMethodId = Number(ship);
  return body;
}

export async function tillStardist(order) {
  const user = process.env.STARDIST_API_USER, pass = process.env.STARDIST_API_PASS;
  if (!user || !pass) { console.log('Stardist API ej konfigurerat – lägg in ordern manuellt i Report:', order.ordernummer); return { ejKonfigurerat: true }; }
  const auth = 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');

  // Samma Stripe-händelse kan komma flera gånger: kontrollera om ordern redan finns hos Stardist.
  const finns = await fetch(`${API}/Orders/GetByExternalOrderIds?ExternalOrderIds=${encodeURIComponent(order.ordernummer)}`, { headers: { authorization: auth } });
  if (finns.ok) {
    const j = await finns.json().catch(() => null);
    const lista = j?.result?.data || j?.data || (Array.isArray(j) ? j : []); // svar: { message, result: { data: [...] } }
    if (lista.length) { console.log('Ordern finns redan hos Stardist', order.ordernummer); return { fannsRedan: true, stardistOrdernr: lista[0]?.orderNumber ?? null }; }
  }

  const res = await fetch(`${API}/Orders/Place`, {
    method: 'POST',
    headers: { authorization: auth, 'content-type': 'application/json' },
    body: JSON.stringify(stardistOrder(order)),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Stardist svarade ${res.status}: ${text.slice(0, 500)}`);
  let svar = null; try { svar = JSON.parse(text)?.result; } catch {}
  console.log('Order skickad till Stardist', order.ordernummer, 'Stardist ordernr', svar?.orderNumber, 'test:', process.env.STARDIST_TEST === 'true');
  return { skickad: true, stardistOrdernr: svar?.orderNumber ?? null };
}
