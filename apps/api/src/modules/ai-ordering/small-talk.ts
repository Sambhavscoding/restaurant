import type { AiChatHistoryTurn } from "@restaurant/shared";
import { normalizeMenuText } from "../menu/menu-search.js";

const RAW_GREETING_LEADS = [
  // English
  "hi",
  "hii",
  "hiii",
  "hey",
  "heyy",
  "hello",
  "helo",
  "hiya",
  "yo",
  "sup",
  "greetings",
  "good morning",
  "good afternoon",
  "good evening",
  "good night",
  // Hinglish
  "namaste",
  "namaskar",
  "namashkar",
  "salam",
  "salaam",
  "adaab",
  "assalamualaikum",
  "assalamu alaikum",
  "ram ram",
  // Hindi
  "नमस्ते",
  "नमस्कार",
  "हेलो",
  "हैलो",
  "हाय",
  "सुप्रभात",
  "शुभ दोपहर",
  "शुभ संध्या",
  "सलाम",
  // Bengali
  "নমস্কার",
  "নমস্তে",
  "হ্যালো",
  "হেলো",
  "হাই",
  "সুপ্রভাত",
  "শুভ অপরাহ্ণ",
  "শুভ সন্ধ্যা",
  "সালাম",
  // Roman Bengali
  "nomoskar",
  "nomoshkar",
];

const RAW_GREETING_ADDRESSEES = [
  "there",
  "ji",
  "sir",
  "madam",
  "maam",
  "bhai",
  "bhaiya",
  "didi",
  "dada",
  "dost",
  "yaar",
  "friend",
  "buddy",
  "जी",
  "भाई",
  "ভায়া",
  "দাদা",
  "দিদি",
];

const RAW_GREETING_FOLLOWUPS = [
  // English
  "how are you",
  "how are u",
  "how r u",
  "how r you",
  "how are you doing",
  "how do you do",
  "how is it going",
  "hows it going",
  "whats up",
  "what s up",
  "what is up",
  "wazzup",
  "all good",
  // Hinglish
  "kaise ho",
  "kaise hain",
  "kaisa hai",
  "kaisi ho",
  "kya haal",
  "kia haal",
  "kya hal",
  "kia hal",
  "kya haal hai",
  "kia haal hai",
  "kya hal hai",
  "kia hal hai",
  "kya haal chaal",
  "kya haal chal",
  "kia haal chaal",
  "kia haal chal",
  "haal chaal",
  "sab theek",
  "sab thik",
  "sab theek hai",
  "sab thik hai",
  "sab badhiya",
  "aur batao",
  // Hindi
  "कैसे हो",
  "कैसे हैं",
  "कैसी हो",
  "क्या हाल",
  "क्या हाल है",
  "क्या हाल चाल",
  "सब ठीक",
  "सब ठीक है",
  "सब बढ़िया",
  "आप कैसे हैं",
  "तुम कैसे हो",
  // Bengali
  "কেমন আছেন",
  "কেমন আছো",
  "কেমন আছ",
  "কী খবর",
  "কি খবর",
  "খবর কী",
  "খবর কি",
  "সব ঠিক",
  "সব ঠিক আছে",
  "আপনি কেমন আছেন",
  "তুমি কেমন আছো",
  // Roman Bengali
  "kemon acho",
  "kemon achen",
  "kemon achho",
  "kemon achhen",
  "ki khobor",
  "khobor ki",
  "sob thik",
  "shob thik",
  "sob bhalo",
];

const RAW_SHOW_MORE_PHRASES = [
  // English
  "more",
  "show more",
  "see more",
  "view more",
  "load more",
  "more please",
  "more pls",
  "show more please",
  "show more pls",
  "show more items",
  "show more options",
  "show more dishes",
  "more items",
  "more options",
  "more dishes",
  "next",
  "next page",
  "next items",
  "next options",
  "next dishes",
  "show next",
  "show next page",
  "any more",
  "anything else",
  "what else",
  "more of these",
  "more of those",
  "more like this",
  "keep going",
  "continue",
  "rest",
  "the rest",
  "show the rest",
  "see the rest",
  // Hinglish
  "aur",
  "or",
  "aur dikhao",
  "or dikhao",
  "aur dikha",
  "aur dikhaiye",
  "aur dikha do",
  "aur bhi",
  "aur bhi dikhao",
  "aur bhi hai",
  "aur kuch",
  "or kuch",
  "aur kuch hai",
  "aur koi",
  "aur hai",
  "aur kya hai",
  "aur items",
  "aur options",
  "aur dishes",
  "aur dikhana",
  "baki",
  "baaki",
  "baki dikhao",
  "baaki dikhao",
  "baki sab",
  "baaki sab",
  "baki sab dikhao",
  "baaki sab dikhao",
  "aage",
  "aage dikhao",
  "aage ka dikhao",
  "next dikhao",
  "agla",
  "agla dikhao",
  "agle dikhao",
  // Hindi
  "और",
  "और दिखाओ",
  "और दिखाइए",
  "और दिखाएं",
  "और दिखाएँ",
  "और दिखा दो",
  "और भी",
  "और भी दिखाओ",
  "और कुछ",
  "और है",
  "और क्या है",
  "और आइटम",
  "और विकल्प",
  "और व्यंजन",
  "बाकी",
  "बाकी दिखाओ",
  "बाकी सब",
  "आगे",
  "आगे दिखाओ",
  "अगला",
  "अगला दिखाओ",
  "अगले दिखाओ",
  // Bengali
  "আরও",
  "আরো",
  "আরও দেখাও",
  "আরো দেখাও",
  "আরও দেখান",
  "আরো দেখান",
  "আরও কিছু",
  "আরো কিছু",
  "আর কিছু",
  "আরও আছে",
  "আরো আছে",
  "আর কী আছে",
  "আর কি আছে",
  "আরও আইটেম",
  "আরো আইটেম",
  "আরও অপশন",
  "আরো অপশন",
  "বাকি",
  "বাকি দেখাও",
  "বাকিগুলো",
  "বাকিগুলো দেখাও",
  "পরেরটা",
  "পরেরগুলো",
  "পরেরগুলো দেখাও",
  // Roman Bengali
  "aro",
  "aro dekhao",
  "aro dekhan",
  "aro kichu",
  "aro ache",
  "ar kichu",
  "ar ki ache",
  "baki dekhao",
  "bakigulo",
  "bakigulo dekhao",
  "porergulo",
  "porergulo dekhao",
];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildAltGroup(phrases: string[]): string {
  const unique = Array.from(
    new Set(phrases.map((p) => normalizeMenuText(p)).filter(Boolean))
  ).sort((a, b) => b.length - a.length);
  return unique.map(escapeRegex).join("|");
}

const LEAD_GROUP = buildAltGroup(RAW_GREETING_LEADS);
const ADDRESSEE_GROUP = buildAltGroup(RAW_GREETING_ADDRESSEES);
const FOLLOWUP_GROUP = buildAltGroup(RAW_GREETING_FOLLOWUPS);

const GREETING_FULL_REGEX = new RegExp(
  `^(?:(?:${LEAD_GROUP})(?: (?:${ADDRESSEE_GROUP}))?(?: (?:${FOLLOWUP_GROUP}))?|(?:${FOLLOWUP_GROUP}))$`,
  "u"
);

const SHOW_MORE_SET = new Set(
  RAW_SHOW_MORE_PHRASES.map((p) => normalizeMenuText(p)).filter(Boolean)
);

/**
 * Returns true only when the ENTIRE message (ignoring case and punctuation)
 * is a greeting or small-talk opener in English, Hinglish, Hindi, or Bengali.
 */
export function isGreeting(message: string): boolean {
  const normalized = normalizeMenuText(message);
  if (!normalized) return false;
  return GREETING_FULL_REGEX.test(normalized);
}

/**
 * Returns true only when the ENTIRE message (ignoring case and punctuation)
 * asks to see more items in English, Hinglish, Hindi, or Bengali.
 */
export function isShowMore(message: string): boolean {
  const normalized = normalizeMenuText(message);
  if (!normalized) return false;
  return SHOW_MORE_SET.has(normalized);
}

export interface ShowMoreContext {
  originalQuery: string | null;
  pagesAlreadyShown: number;
}

/**
 * Walks backwards through chat history to find the last real user request
 * before a "show more" turn and counts how many pages were already shown.
 */
export function resolveShowMoreContext(
  history: AiChatHistoryTurn[] | undefined
): ShowMoreContext {
  if (!Array.isArray(history) || history.length === 0) {
    return { originalQuery: null, pagesAlreadyShown: 0 };
  }

  let showMoreCount = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const turn = history[i];
    if (!turn || turn.role !== "user") continue;
    const text = turn.content.trim();
    if (!text) continue;
    if (isShowMore(text)) {
      showMoreCount += 1;
      continue;
    }
    if (isGreeting(text)) {
      continue;
    }
    return {
      originalQuery: text,
      pagesAlreadyShown: 1 + showMoreCount,
    };
  }

  return { originalQuery: null, pagesAlreadyShown: 0 };
}
