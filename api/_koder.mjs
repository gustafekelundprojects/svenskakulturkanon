// Personliga koder: specialpris och möjlighet att hämta boken hos personen koden tillhör.
// Koderna ligger i miljövariabeln PERSONALKODER i Vercel (inte i koden), som JSON, t.ex.:
// {"GUSTAF450":{"namn":"Gustaf","pris":450,"hamtning":"Hämtas hos Gustaf (Lidingö)"},
//  "AGNETA450":{"namn":"Agneta","pris":450,"hamtning":"Hämtas hos Agneta (Stockholm)"}}
let cache;
function koder() {
  if (cache) return cache;
  try { cache = Object.fromEntries(Object.entries(JSON.parse(process.env.PERSONALKODER || '{}')).map(([k, v]) => [k.trim().toUpperCase(), v])); }
  catch { console.error('PERSONALKODER är inte giltig JSON'); cache = {}; }
  return cache;
}
export function hittaKod(kod) {
  if (!kod || typeof kod !== 'string') return null;
  const k = koder()[kod.trim().toUpperCase()];
  if (!k || !(k.pris > 0)) return null;
  return { namn: String(k.namn || 'Förlaget'), pris: Number(k.pris), hamtning: String(k.hamtning || `Hämtas hos ${k.namn}`) };
}
