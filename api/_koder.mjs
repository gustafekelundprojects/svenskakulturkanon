// Personliga koder: specialpris och möjlighet att hämta boken hos personen koden tillhör.
// Koderna ligger i miljövariabeln PERSONALKODER i Vercel (inte i koden), som JSON, t.ex.:
// {"GUSTAF450":{"namn":"Gustaf","pris":450,"hamtning":"Hämtas hos Gustaf (Lidingö)"},
//  "AGNETA450":{"namn":"Agneta","pris":450,"hamtning":"Hämtas hos Agneta (Stockholm)"}}
let cache, fel = null;
// Tål vanliga misstag när värdet klistras in i Vercel: typografiska citattecken (”…” “…” ’…’),
// avslutande kommatecken och saknade klammerparenteser runt det hela.
function tolka(raw) {
  let t = String(raw || '').trim().replace(/[\u201C\u201D\u201E\u201F\u2033\u00AB\u00BB]/g, '"').replace(/[\u2018\u2019]/g, "'").replace(/,\s*([}\]])/g, '$1');
  if (t && !t.startsWith('{')) t = '{' + t + '}';
  return JSON.parse(t || '{}');
}
function koder() {
  if (cache) return cache;
  try { cache = Object.fromEntries(Object.entries(tolka(process.env.PERSONALKODER)).map(([k, v]) => [k.trim().toUpperCase(), v])); fel = null; }
  catch (e) { console.error('PERSONALKODER är inte giltig JSON:', e.message); fel = 'PERSONALKODER kunde inte läsas (inte giltig JSON)'; cache = {}; }
  return cache;
}
// För felsökning: antal giltiga koder och eventuellt fel – aldrig själva koderna.
export function kodStatus() {
  const k = koder();
  return { finnsVariabel: !!process.env.PERSONALKODER, antalKoder: Object.values(k).filter(v => v && Number(v.pris) > 0).length, fel };
}
export function hittaKod(kod) {
  if (!kod || typeof kod !== 'string') return null;
  const k = koder()[kod.trim().toUpperCase()];
  if (!k || !(Number(k.pris) > 0)) return null;
  return { namn: String(k.namn || 'Förlaget'), pris: Number(k.pris), hamtning: String(k.hamtning || `Hämtas hos ${k.namn}`) };
}
