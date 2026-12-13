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

const PRIMARY = {
  en: {
    Friendly: [
      "Hi! {instituteName} in {city} runs a warm, supportive {exam} batch. {offerLine}Message us to know more.",
      "Thinking about {exam}? {instituteName} ({city}) helps you prepare, step by step. {offerLine}Send us a message.",
    ],
    Urgent: [
      "{exam} batch at {instituteName}, {city} is filling up fast. {offerLine}Book your seat today.",
      "Don't wait — {exam} seats at {instituteName} ({city}) are limited. {offerLine}Reply now to secure yours.",
    ],
    Premium: [
      "{instituteName} in {city} offers a focused {exam} programme built on experienced faculty. {offerLine}Learn more.",
      "Prepare for {exam} with {instituteName}'s structured approach in {city}. {offerLine}Discover the programme.",
    ],
  },
  ta: {
    Friendly: [
      "வணக்கம்! {instituteName} ({city}) அன்பான முறையில் {exam} பயிற்சி அளிக்கிறது. {offerLine}மேலும் அறிய மெசேஜ் அனுப்புங்கள்.",
      "{exam} பற்றி யோசிக்கிறீர்களா? {instituteName} ({city}) படிப்படியாக உதவும். {offerLine}மெசேஜ் அனுப்புங்கள்.",
    ],
    Urgent: [
      "{instituteName} ({city}) இல் {exam} பேட்ச் இடங்கள் விரைவில் நிரம்பும். {offerLine}இன்றே இடத்தை பதிவு செய்யுங்கள்.",
      "காத்திருக்க வேண்டாம் — {instituteName} ({city}) இல் {exam} இடங்கள் குறைவு. {offerLine}இப்போதே பதில் அளியுங்கள்.",
    ],
    Premium: [
      "{instituteName} ({city}) அனுபவமிக்க ஆசிரியர்களுடன் {exam} பயிற்சி அளிக்கிறது. {offerLine}மேலும் அறிய தொடர்பு கொள்ளுங்கள்.",
      "{instituteName} இன் கட்டமைக்கப்பட்ட அணுகுமுறையுடன் {exam} க்கு தயாராகுங்கள், {city} இல். {offerLine}நிகழ்ச்சி நிரலை அறியுங்கள்.",
    ],
  },
  tg: {
    Friendly: [
      "Hi! {instituteName} ({city}) friendly-ah {exam} batch nadathurom. {offerLine}Details ku message pannunga.",
      "{exam} pathi yosikaleenga? {instituteName} ({city}) step by step help pannum. {offerLine}Message pannunga.",
    ],
    Urgent: [
      "{instituteName} ({city}) la {exam} batch seats fast-ah fill aaguthu. {offerLine}Indha naale seat book pannunga.",
      "Wait pannaadheenga — {instituteName} ({city}) la {exam} seats kammi. {offerLine}Ippove reply pannunga.",
    ],
    Premium: [
      "{instituteName} ({city}) experienced faculty oda {exam} prepare panna help pannum. {offerLine}More ku message pannunga.",
      "{instituteName} oda structured approach la {exam} ku ready aagunga, {city} la. {offerLine}Programme pathi therinchikonga.",
    ],
  },
};

const fill = (template, vars) => template.replace(/\{(\w+)\}/g, (_, key) => (vars[key] ?? ""));
const clampLen = (s, max) => (s.length <= max ? s : s.slice(0, max - 1).trimEnd() + "…");
const tagify = (value) => String(value || "").replace(/[^\p{L}\p{N}]/gu, "");

export function templateCopy({ exam, instituteName, city, offer, tone, includeRealResults, realResultsText }) {
  const safeTone = TONES.includes(tone) ? tone : "Friendly";
  const vars = { exam: exam || "the exam", instituteName: instituteName || "our institute", city: city || "Chennai" };
  const offerLine = offer ? `${offer}. ` : "";
  const resultsLine = includeRealResults && realResultsText ? realResultsText.trim() : "";
  const cta = CTA_BY_TONE[safeTone];
  const year = new Date().getFullYear();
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
    const primaryTexts = PRIMARY[lang][safeTone].map((t) => {
      const firstLine = clampLen(fill(t, { ...vars, offerLine }), 125);
      return resultsLine ? `${firstLine}\n${resultsLine}` : firstLine;
    });
    languages[lang] = { headlines, primaryTexts, cta, hashtags };
  }
  return languages;
}

export function buildAiPrompt({ exam, instituteName, city, offer, tone, languages, includeRealResults, realResultsText, postCaption }) {
  const safeTone = TONES.includes(tone) ? tone : "Friendly";
  const langNames = { en: "English", ta: "Tamil (proper Tamil script, not romanized)", tg: "Tanglish (Tamil language written in English/Roman letters, mixed with English words)" };
  const wanted = languages.map((l) => `"${l}" (${langNames[l]})`).join(", ");
  return `You write Meta (Instagram/Facebook) ad copy for a coaching institute in Tamil Nadu, India.
Institute: ${instituteName || "the institute"}. City: ${city || "Chennai"}. Exam/course: ${exam || "the exam"}. Tone: ${safeTone}.
${offer ? `Offer to mention (use only this, do not add numbers or terms not given): ${offer}` : "No special offer was given; do not invent one."}
${postCaption ? `This copy promotes an existing Instagram post with caption: ${postCaption.slice(0, 500)}` : ""}
${includeRealResults && realResultsText ? `You may include this real-results text VERBATIM, unedited, in at most one primary text: "${realResultsText.slice(0, 400)}"` : "Do not state or imply any results, ranks, marks, selections, pass rates or guarantees. Do not invent statistics, testimonials, or deadlines."}
Write copy for these languages: ${wanted}.
For EACH requested language return: "headlines" (exactly 3 strings, each at most 40 characters), "primaryTexts" (exactly 2 strings, each a single line at most 125 characters — if real-results text is included, put it on its own second line separated by a newline and do not count it in the 125-character limit), "cta" (must be exactly one of these three strings, the SAME choice for every language: "Send message", "Learn more", "Book now" — pick the one that best fits the tone), "hashtags" (exactly 10 short hashtags relevant to the exam, the city, and Tamil Nadu, formatted like #Example with no spaces).
Return ONLY a JSON object shaped like {"en":{"headlines":[...],"primaryTexts":[...],"cta":"...","hashtags":[...]},"ta":{...}} containing only the requested language keys. No prose, no markdown fences.`;
}
