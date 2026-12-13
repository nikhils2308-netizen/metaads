// Ad copy generator: built-in template engine (always available) plus an optional
// prompt builder for the Anthropic-backed path. Never invents results/claims;
// "real results" text is only ever the user's own typed text, inserted verbatim.
export const TONES = ["Friendly", "Urgent", "Premium"];
export const LANGUAGES = ["en", "ta", "tg"];
const CTA_BY_TONE = { Friendly: "Send message", Urgent: "Book now", Premium: "Learn more" };

const HEADLINES = {
  en: {
    Friendly: ["{exam} Coaching in {city}", "Join {instituteName} for {exam}", "Free {exam} Counselling – {city}"],
    Urgent: ["{exam} Seats Filling Fast – {city}", "Last Chance: {exam} Batch, {city}", "Enrol Today for {exam} Coaching"],
    Premium: ["{city}'s Trusted {exam} Institute", "{instituteName}: Excellence in {exam}", "Elevate Your {exam} Preparation"],
  },
  ta: {
    Friendly: ["{city} இல் {exam} பயிற்சி", "{instituteName} உடன் சேருங்கள்", "இலவச {exam} ஆலோசனை"],
    Urgent: ["{exam} இடங்கள் விரைவில் முடிவு", "கடைசி வாய்ப்பு: {exam} பேட்ச்", "இன்றே சேருங்கள் {exam}"],
    Premium: ["{city} நம்பகமான {exam} நிறுவனம்", "{instituteName}: சிறப்பு {exam} பயிற்சி", "உங்கள் {exam} தயாரிப்பை மேம்படுத்துங்கள்"],
  },
  tg: {
    Friendly: ["{city} la {exam} Coaching", "{instituteName} la Join Pannunga", "Free {exam} Counselling"],
    Urgent: ["{exam} Seats Fast-ah Fill Aaguthu", "Last Chance: {exam} Batch", "Indha Naale Join Pannunga"],
    Premium: ["{city} oda Trusted {exam} Institute", "{instituteName}: {exam} la Excellence", "Unga {exam} Prep-ah Level Up Pannunga"],
  },
};

// Each primary-text slot has a "long" and a "short" phrasing of the SAME complete
// sentence (no trailing call-to-action clause — that lives in the separate cta
// field). We pick whichever fully-filled variant fits the 125-char first-line
// limit; we never slice a sentence mid-word or append an ellipsis.
const PRIMARY = {
  en: {
    Friendly: [
      { long: "Hi! {instituteName} in {city} runs a warm, supportive {exam} batch for students who want real guidance.",
        short: "Hi! {instituteName} ({city}) runs a friendly {exam} batch." },
      { long: "Thinking about {exam}? {instituteName} in {city} helps you prepare for it, step by step, with full support.",
        short: "Thinking about {exam}? {instituteName} in {city} can help you prepare." },
    ],
    Urgent: [
      { long: "The {exam} batch at {instituteName} in {city} is filling up fast, so don't wait too long to join.",
        short: "{exam} batch at {instituteName} in {city} is filling up fast." },
      { long: "Seats for the {exam} batch at {instituteName} in {city} are limited and going quickly right now.",
        short: "{exam} seats at {instituteName} in {city} are limited." },
    ],
    Premium: [
      { long: "{instituteName} in {city} offers a focused {exam} programme built on experienced, dedicated faculty.",
        short: "{instituteName} in {city} offers a focused {exam} programme." },
      { long: "Prepare for {exam} with {instituteName}'s structured, considered approach to coaching in {city}.",
        short: "{instituteName}'s structured {exam} programme in {city}." },
    ],
  },
  ta: {
    Friendly: [
      { long: "வணக்கம்! {instituteName} ({city}) அன்பான முறையில் {exam} பயிற்சி மாணவர்களுக்கு அளிக்கிறது.",
        short: "வணக்கம்! {instituteName} ({city}) {exam} பயிற்சி அளிக்கிறது." },
      { long: "{exam} பற்றி யோசிக்கிறீர்களா? {instituteName} ({city}) படிப்படியாக முழு ஆதரவுடன் உதவும்.",
        short: "{exam} பற்றி யோசிக்கிறீர்களா? {instituteName} ({city}) உதவும்." },
    ],
    Urgent: [
      { long: "{instituteName} ({city}) இல் {exam} பேட்ச் இடங்கள் விரைவில் நிரம்பி வருகின்றன, தாமதிக்க வேண்டாம்.",
        short: "{instituteName} ({city}) இல் {exam} இடங்கள் விரைவில் நிரம்பும்." },
      { long: "{instituteName} ({city}) இல் {exam} க்கான இடங்கள் குறைவாக உள்ளன, விரைவில் முடிவெடுங்கள்.",
        short: "{instituteName} ({city}) இல் {exam} இடங்கள் குறைவு." },
    ],
    Premium: [
      { long: "{instituteName} ({city}) அனுபவமிக்க, அர்ப்பணிப்புள்ள ஆசிரியர்களுடன் {exam} பயிற்சி அளிக்கிறது.",
        short: "{instituteName} ({city}) தரமான {exam} பயிற்சி அளிக்கிறது." },
      { long: "{instituteName} இன் கட்டமைக்கப்பட்ட அணுகுமுறையுடன் {exam} க்கு {city} இல் தயாராகுங்கள்.",
        short: "{instituteName} இன் கட்டமைக்கப்பட்ட {exam} பயிற்சி, {city}." },
    ],
  },
  tg: {
    Friendly: [
      { long: "Hi! {instituteName} ({city}) friendly-ah {exam} batch nadathurom, students ku real guidance kudukrom.",
        short: "Hi! {instituteName} ({city}) friendly-ah {exam} batch nadathurom." },
      { long: "{exam} pathi yosikaleenga? {instituteName} ({city}) step by step full support kudukum.",
        short: "{exam} pathi yosikaleenga? {instituteName} ({city}) help pannum." },
    ],
    Urgent: [
      { long: "{instituteName} ({city}) la {exam} batch seats fast-ah fill aaguthu, late pannaadheenga.",
        short: "{instituteName} ({city}) la {exam} batch seats fast-ah fill aaguthu." },
      { long: "{instituteName} ({city}) la {exam} seats kammi irukku, ippove decide pannunga.",
        short: "{instituteName} ({city}) la {exam} seats kammi irukku." },
    ],
    Premium: [
      { long: "{instituteName} ({city}) experienced, dedicated faculty oda {exam} programme nadathurom.",
        short: "{instituteName} ({city}) oda quality {exam} programme." },
      { long: "{instituteName} oda structured approach la {exam} ku {city} la ready aagunga.",
        short: "{instituteName} oda structured {exam} programme, {city}." },
    ],
  },
};

const fill = (template, vars) => template.replace(/\{(\w+)\}/g, (_, key) => (vars[key] ?? ""));
const clampLen = (s, max) => (s.length <= max ? s : s.slice(0, max - 1).trimEnd() + "…");
const tagify = (value) => String(value || "").replace(/[^\p{L}\p{N}]/gu, "");

// Exams are marketed toward the next upcoming sitting. Once this year's usual
// exam season (roughly Jan-Jun) has passed, switch the hashtag year forward.
export function nextExamYear(now = new Date()) {
  const year = now.getFullYear();
  return now.getMonth() >= 6 ? year + 1 : year;
}

// Picks the fully-filled sentence that fits within `max` chars, preferring the
// more detailed phrasing. Never slices mid-sentence or appends an ellipsis —
// if even the short variant overflows (an unusually long institute name), the
// complete short sentence is still used as-is rather than being cut.
function firstLine(variant, vars, max) {
  const long = fill(variant.long, vars);
  if (long.length <= max) return long;
  return fill(variant.short, vars);
}

export function templateCopy({ exam, instituteName, city, offer, tone, includeRealResults, realResultsText }) {
  const safeTone = TONES.includes(tone) ? tone : "Friendly";
  const vars = { exam: exam || "the exam", instituteName: instituteName || "our institute", city: city || "Chennai" };
  const offerLine = offer ? `Offer: ${offer}` : "";
  const resultsLine = includeRealResults && realResultsText ? realResultsText.trim() : "";
  const cta = CTA_BY_TONE[safeTone];
  const year = nextExamYear();
  const examTag = tagify(exam) || "Exam";
  const cityTag = tagify(city) || "Chennai";
  const instTag = tagify(instituteName) || "Institute";
  const hashtags = Array.from(new Set([
    `#${examTag}`, `#${examTag}Coaching`, `#${examTag}${year}`, `#${examTag}Preparation`,
    `#${cityTag}`, `#${cityTag}Coaching`, "#TamilNadu", "#TNAdmissions", `#${instTag}`, "#AdmissionsOpen",
  ])).slice(0, 10);
  const languages = {};
  for (const lang of LANGUAGES) {
    const headlines = HEADLINES[lang][safeTone].map((t) => clampLen(fill(t, vars), 40));
    const primaryTexts = PRIMARY[lang][safeTone].map((variant) => {
      const first = firstLine(variant, vars, 125);
      const extra = [offerLine, resultsLine].filter(Boolean);
      return extra.length ? `${first}\n${extra.join("\n")}` : first;
    });
    languages[lang] = { headlines, primaryTexts, cta, hashtags };
  }
  return languages;
}

export function buildAiPrompt({ exam, instituteName, city, offer, tone, languages, includeRealResults, realResultsText, postCaption }) {
  const safeTone = TONES.includes(tone) ? tone : "Friendly";
  const langNames = { en: "English", ta: "Tamil (proper Tamil script, not romanized)", tg: "Tanglish (Tamil language written in English/Roman letters, mixed with English words)" };
  const wanted = languages.map((l) => `"${l}" (${langNames[l]})`).join(", ");
  const year = nextExamYear();
  return `You write Meta (Instagram/Facebook) ad copy for a coaching institute in Tamil Nadu, India.
Institute: ${instituteName || "the institute"}. City: ${city || "Chennai"}. Exam/course: ${exam || "the exam"}. Tone: ${safeTone}.
${offer ? `Offer to mention (use only this, do not add numbers or terms not given): ${offer}` : "No special offer was given; do not invent one."}
${postCaption ? `This copy promotes an existing Instagram post with caption: ${postCaption.slice(0, 500)}` : ""}
${includeRealResults && realResultsText ? `You may include this real-results text VERBATIM, unedited, in at most one primary text: "${realResultsText.slice(0, 400)}"` : "Do not state or imply any results, ranks, marks, selections, pass rates or guarantees. Do not invent statistics, testimonials, or deadlines."}
Write copy for these languages: ${wanted}.
For EACH requested language return: "headlines" (exactly 3 strings, each at most 40 characters), "primaryTexts" (exactly 2 strings, each a complete sentence — never truncated or ending in an ellipsis — whose first line is at most 125 characters; if it does not fit, rewrite it as a shorter complete sentence rather than cutting it off; if real-results text or the offer is included, put each on its own extra line, not counted in the 125-character limit), "cta" (must be exactly one of these three strings, the SAME choice for every language: "Send message", "Learn more", "Book now" — pick the one that best fits the tone), "hashtags" (exactly 10 short hashtags relevant to the exam, the city, and Tamil Nadu, formatted like #Example with no spaces; if you include an exam-year hashtag, use ${year}, the next upcoming exam year, not the current calendar year).
Return ONLY a JSON object shaped like {"en":{"headlines":[...],"primaryTexts":[...],"cta":"...","hashtags":[...]},"ta":{...}} containing only the requested language keys. No prose, no markdown fences.`;
}
