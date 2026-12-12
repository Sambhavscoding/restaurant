import { normalizeMenuText } from "../menu/menu-search.js";

/**
 * Deterministic allergy/intolerance keyword detector across:
 * - English
 * - Hindi (Devanagari & Roman/Hinglish)
 * - Bengali (Bengali script & Roman)
 *
 * Never stores or logs matched text.
 */
const ALLERGY_KEYWORDS = [
  // English
  "allergy",
  "allergies",
  "allergic",
  "anaphylaxis",
  "celiac",
  "coeliac",
  "peanut",
  "peanuts",
  "tree nut",
  "nuts",
  "nut free",
  "gluten",
  "dairy",
  "lactose",
  "shellfish",
  "sesame",
  "soy",
  "soya",
  // Hindi (Devanagari)
  "एलर्जी",
  "अलर्जी",
  "मूंगफली",
  "काजू",
  "बादाम",
  "लैक्टोज",
  "ग्लूटेन",
  // Hindi / Hinglish (Roman)
  "elergy",
  "elarji",
  "moongfali",
  "mungfali",
  "kaju",
  "badam",
  "doodh se",
  // Bengali (Bengali script)
  "অ্যালার্জি",
  "এলার্জি",
  "চিনাবাদাম",
  "বাদাম",
  "কাজু",
  "ল্যাকটোজ",
  "গ্লুটেন",
  "চিংড়ি",
  // Bengali (Roman)
  "chinabadam",
  "chingri",
];

const NORMALIZED_KEYWORDS = ALLERGY_KEYWORDS.map((kw) => normalizeMenuText(kw)).filter(Boolean);

export function containsAllergyMention(rawMessage: string): boolean {
  if (!rawMessage) return false;
  const normalized = normalizeMenuText(rawMessage);
  const lower = rawMessage.toLowerCase();

  for (const kw of ALLERGY_KEYWORDS) {
    if (lower.includes(kw.toLowerCase())) {
      return true;
    }
  }
  for (const kw of NORMALIZED_KEYWORDS) {
    if (normalized.includes(kw)) {
      return true;
    }
  }
  return false;
}
