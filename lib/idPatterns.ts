import type { PatternRule } from "./rules";
import { ci } from "./rules";
import {
  aadhaarValid, cardNumberValid, chinaIdValid, panValid, sinValid, spanishIdValid, ssnValid, turkishIdValid,
} from "./validators";

// Identity-document and payment-card detectors.
//
// Two groups, because rule order matters (the first rule to claim a box wins):
//   strongIdRules  - self-validating formats (checksums, fixed prefixes). They run BEFORE the phone/CNIC rules so a
//                    card or national ID is labelled for what it is instead of being read as a phone number.
//   labeledIdRules - values that are only recognisable by the label in front of them ("DOB:", "Passport No:").
//                    They run after the numeric rules.
//
// Texts reach these regexes with OCR words joined by single spaces, so separators are matched as [ -].

const MONTHS = "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
const DATE_VALUE = [
  String.raw`\d{1,2}[ /.\-]\d{1,2}[ /.\-](?:19|20)?\d{2}`, // 12/05/1990, 12-05-90, 12 05 1990
  String.raw`(?:19|20)\d{2}[ /.\-]\d{1,2}[ /.\-]\d{1,2}`, // 1990-05-12
  String.raw`\d{1,2}(?:st|nd|rd|th)?[ \-.]*${MONTHS}\.?,?[ \-.]*(?:19|20)?\d{2}`, // 12 May 1990, 12-May-90
  String.raw`${MONTHS}\.?[ \-.]*\d{1,2}(?:st|nd|rd|th)?,?[ \-.]*(?:19|20)\d{2}`, // May 12, 1990
].join("|");

const LABEL_END = String.raw`\s*[:\-.#]?\s*`;
// "no", "no.", "number", "num", "nr", "#" or "id" in any case (used inside look-behinds, so it must be case-insensitive by itself).
const NO_WORD = `(?:${ci("number")}|${ci("num")}\\.?|${ci("no")}\\.?|${ci("nr")}\\.?|#|${ci("id")})`;

// Words that look like plate letters but are currency codes, months, weekdays or common abbreviations.
const NOT_PLATE_LETTERS = new Set((
  "PKR USD EUR GBP AED SAR INR CAD AUD JPY CNY CHF NZD QAR KWD OMR BHD TRY RUB ZAR SGD HKD MYR THB IDR BDT LKR NPR " +
  "JAN FEB MAR APR MAY JUN JUL AUG SEP SEPT OCT NOV DEC MON TUE WED THU FRI SAT SUN " +
  "REF TID STAN INV ORD SKU ISO RFC API PDF USB SSD HDD GPU CPU RAM ATX COM NET ORG TXN RRN MID AUTH APP " +
  "VAT GST TAX NTN STN CNIC IBAN SWIFT BIC PIN OTP CVV CVC FAQ FYI ETA ETD EOD PO AM PM NO ID FY PK"
).split(" "));

const VEHICLE_CONTEXT = /\b(?:vehicle|car|bike|motorcycle|motorbike|truck|van|rickshaw|taxi|plate|plates|registration|reg\.?|excise|token\s+tax|challan|traffic|motor|licen[cs]e\s+plate|parking|toll|owner|make|model|chassis|engine)\b/i;

export const strongIdRules: PatternRule[] = [
  {
    // Payment cards: 14-19 digits in groups, Luhn-valid and with a real issuer prefix.
    category: "Card number",
    regex: /(?<![\d-])\d(?:[ -]?\d){13,18}(?![\d-])/g,
    confidence: "Pattern match",
    validate: (value) => cardNumberValid(value),
  },
  {
    // Card security code and expiry, only when labelled.
    category: "Card number",
    regex: new RegExp(`(?<=\\b(?:${ci("cvv2")}|${ci("cvv")}|${ci("cvc2")}|${ci("cvc")}|${ci("cid")}|${ci("security")}\\s${ci("code")}|${ci("card")}\\s${ci("code")})${LABEL_END})\\d{3,4}(?!\\d)`, "g"),
    confidence: "Heuristic",
  },
  {
    category: "Card number",
    regex: new RegExp(`(?<=\\b(?:${ci("exp")}(?:${ci("iry")}|${ci("ires")})?(?:\\s${ci("date")})?|${ci("valid")}\\s(?:${ci("thru")}|${ci("through")}|${ci("till")}|${ci("until")}))${LABEL_END})(?:0[1-9]|1[0-2])\\s?[/-]\\s?(?:\\d{4}|\\d{2})(?!\\d)`, "g"),
    confidence: "Heuristic",
  },
  {
    // US Social Security Number written 123-45-6789 or 123 45 6789.
    category: "National ID",
    regex: /(?<![\d-])\d{3}[ -]\d{2}[ -]\d{4}(?![\d-])/g,
    confidence: "Pattern match",
    validate: (value) => ssnValid(value),
  },
  {
    // UK National Insurance number.
    category: "National ID",
    regex: /\b(?!BG|GB|NK|KN|TN|NT|ZZ)[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z] ?\d{2} ?\d{2} ?\d{2} ?[A-D]\b/g,
    confidence: "Pattern match",
  },
  {
    // Indian Aadhaar: 12 digits, Verhoeff-valid.
    category: "National ID",
    regex: /(?<![\d-])[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}(?![\d-])/g,
    confidence: "Pattern match",
    // +92 3xx mobile numbers are 12 digits too; leave those to the phone rule.
    validate: (value) => aadhaarValid(value) && !/^923/.test(value.replace(/\D/g, "")),
  },
  {
    // Indian PAN.
    category: "National ID",
    regex: /\b[A-Z]{5}\d{4}[A-Z]\b/g,
    confidence: "Pattern match",
    validate: (value) => panValid(value),
  },
  {
    // Canadian SIN written 123-456-782 or 123 456 782.
    category: "National ID",
    regex: /(?<![\d-])\d{3}[ -]\d{3}[ -]\d{3}(?![\d-])/g,
    confidence: "Heuristic",
    validate: (value) => sinValid(value),
  },
  {
    // UAE Emirates ID: 784-YYYY-NNNNNNN-C.
    category: "National ID",
    regex: /(?<![\d-])784[ -]?\d{4}[ -]?\d{7}[ -]?\d(?![\d-])/g,
    confidence: "Pattern match",
  },
  {
    // Chinese resident identity card number.
    category: "National ID",
    regex: /(?<![\dXx])[1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![\dXx])/g,
    confidence: "Pattern match",
    validate: (value) => chinaIdValid(value),
  },
  {
    // Spanish DNI / NIE.
    category: "National ID",
    regex: /\b(?:\d{8}[ -]?[A-Z]|[XYZ][ -]?\d{7}[ -]?[A-Z])\b/g,
    confidence: "Pattern match",
    validate: (value) => spanishIdValid(value),
  },
  {
    // Turkish TC Kimlik No.
    category: "National ID",
    regex: /(?<!\d)[1-9]\d{10}(?!\d)/g,
    confidence: "Heuristic",
    validate: (value) => turkishIdValid(value),
  },
  {
    // Machine-readable zone of a passport or ID card: one long token of A-Z, 0-9 and "<" fillers.
    category: "Passport number",
    regex: /(?<![A-Za-z0-9<])(?:[PIAC][<«][A-Z]{3}|[A-Z0-9<«]{9}[0-9<«][A-Z<«]{3}\d{6}[0-9<«][MF<«]\d{6})[A-Z0-9<«]{12,}(?![A-Za-z0-9<])/g,
    confidence: "Pattern match",
    validate: (value) => (value.match(/[<«]/g) ?? []).length >= 3,
  },
  {
    // UK driving licence number: 16 characters with a fixed layout.
    category: "Driving licence",
    regex: /\b[A-Z9]{5}\d{6}[A-Z9]{2}\d[A-Z]{2}\b/g,
    confidence: "Pattern match",
  },
  {
    // Indian driving licence: state code, RTO code, year, 7 serial digits.
    category: "Driving licence",
    regex: /\b[A-Z]{2}[ -]?\d{2}[ -]?(?:19|20)\d{2}\d{7}\b/g,
    confidence: "Pattern match",
  },
];

const labelWords = (words: string[]) => `(?:${words.join("|")})`;

export const labeledIdRules: PatternRule[] = [
  {
    // Date of birth, only after a birth label.
    category: "Date of birth",
    regex: new RegExp(
      `(?<=\\b${labelWords([
        `${ci("d")}\\.?\\s?${ci("o")}\\.?\\s?${ci("b")}\\.?`,
        `${ci("date")}\\s${ci("of")}\\s${ci("birth")}`,
        `${ci("birth")}\\s?${ci("date")}`,
        `${ci("birthday")}`,
        `${ci("born")}(?:\\s${ci("on")})?`,
        `${ci("tareekh")}\\s${ci("e")}\\s${ci("paidaish")}`,
      ])}${LABEL_END})(?:${DATE_VALUE})(?![\\d])`,
      "gi",
    ),
    confidence: "Pattern match",
  },
  {
    category: "Passport number",
    regex: new RegExp(`(?<=\\b${labelWords([ci("passport"), ci("passeport"), ci("pasaporte")])}\\s?(?:${NO_WORD})?${LABEL_END})(?=[A-Za-z0-9]*\\d)[A-Za-z0-9]{6,9}(?![A-Za-z0-9])`, "g"),
    confidence: "Pattern match",
  },
  {
    // Pakistani passports: two letters then seven digits. Unlabelled, so only a heuristic.
    category: "Passport number",
    regex: /(?<![A-Za-z0-9])[A-Z]{2}\d{7}(?![A-Za-z0-9])/g,
    confidence: "Heuristic",
    validate: (value) => !NOT_PLATE_LETTERS.has(value.slice(0, 2)),
  },
  {
    category: "Driving licence",
    regex: new RegExp(
      `(?<=\\b${labelWords([
        `${ci("driving")}\\s${ci("licence")}`, `${ci("driving")}\\s${ci("license")}`,
        `${ci("driver")}(?:['’]?${ci("s")})?\\s${ci("licence")}`, `${ci("driver")}(?:['’]?${ci("s")})?\\s${ci("license")}`,
        `${ci("licence")}\\s?${NO_WORD}`, `${ci("license")}\\s?${NO_WORD}`,
        `\\bDLN?\\.?\\s?${NO_WORD}`, `\\bD\\/L\\s?${NO_WORD}?`,
      ])}${LABEL_END})(?=[A-Za-z0-9/-]*\\d)[A-Za-z0-9][A-Za-z0-9/-]{5,19}(?![A-Za-z0-9/-])`,
      "g",
    ),
    confidence: "Heuristic",
  },
  {
    // "National ID: ...", "Identity card no ...", "NID: ..." and similar.
    category: "National ID",
    regex: new RegExp(
      `(?<=\\b${labelWords([
        `${ci("national")}\\s${ci("id")}(?:\\s${ci("card")})?(?:\\s${NO_WORD})?`,
        `${ci("identity")}\\s(?:${ci("card")}\\s)?${NO_WORD}`,
        `${ci("id")}\\s${ci("card")}\\s${NO_WORD}`,
        `${ci("identification")}\\s${NO_WORD}`,
        `${ci("id")}\\s(?:${ci("no")}\\.?|${ci("number")}|#)`,
        `${ci("emirates")}\\s${ci("id")}`, `${ci("aadhaar")}`, `${ci("aadhar")}`, `${ci("iqama")}`,
        `${ci("ssn")}`, `${ci("social")}\\s${ci("security")}(?:\\s${NO_WORD})?`, `${ci("social")}\\s${ci("insurance")}(?:\\s${NO_WORD})?`,
        `${ci("tax")}\\s${ci("id")}`, `${ci("nino")}`,
      ])}${LABEL_END})(?=[A-Za-z0-9-]*\\d)[A-Za-z0-9][A-Za-z0-9-]{5,19}(?:[ ]\\d{3,6}){0,3}(?![A-Za-z0-9])`,
      "g",
    ),
    confidence: "Heuristic",
  },
  {
    // Short labels need a real separator so ordinary words are not mistaken for labels.
    category: "National ID",
    regex: new RegExp(`(?<=\\b(?:NID|SIN|TIN|NIC|ID)\\s?[:#-]\\s?)(?=[A-Za-z0-9-]*\\d)[A-Za-z0-9][A-Za-z0-9-]{6,19}(?![A-Za-z0-9])`, "g"),
    confidence: "Heuristic",
  },
  {
    // Licence plate after a plate/registration label.
    category: "Licence plate",
    regex: new RegExp(
      `(?<=\\b${labelWords([
        `${ci("licence")}\\s${ci("plate")}(?:\\s${NO_WORD})?`, `${ci("license")}\\s${ci("plate")}(?:\\s${NO_WORD})?`,
        `${ci("number")}\\s${ci("plate")}`, `${ci("plate")}\\s${NO_WORD}`,
        `${ci("reg")}(?:${ci("istration")})?\\.?\\s?${NO_WORD}`, `${ci("registration")}\\s${ci("plate")}`,
        `${ci("vehicle")}\\s(?:${NO_WORD}|${ci("registration")}|${ci("reg")}\\.?)`, `${ci("car")}\\s${NO_WORD}`, `${ci("veh")}\\.?\\s${NO_WORD}`,
      ])}${LABEL_END})(?=[A-Z0-9 -]*\\d)(?:[A-Z]{1,3}[ -]?\\d{1,4}(?:[ -]?[A-Z]{1,3})?(?:[ -]?\\d{1,4})?|[A-Z]{2}\\d{2} ?[A-Z]{3})(?![A-Za-z0-9])`,
      "g",
    ),
    confidence: "Heuristic",
    validate: (value) => value.replace(/[ -]/g, "").length >= 4,
  },
];

export const plateRules: PatternRule[] = [
  {
    // Pakistani provincial format: LEA-21-1234, LES 17 123.
    category: "Licence plate",
    regex: /(?<![A-Za-z0-9])[A-Z]{2,3}[ -]\d{2}[ -]\d{1,4}(?![A-Za-z0-9])/g,
    confidence: "Heuristic",
    validate: (value) => {
      const letters = value.slice(0, value.search(/[ -]/));
      const parts = value.split(/[ -]/);
      if (NOT_PLATE_LETTERS.has(letters)) return false;
      const last = parts[parts.length - 1];
      if (/^(19|20)\d{2}$/.test(last)) return false; // "FEB 12 2024" is a date, not a plate
      // Two-letter prefixes (also seen in times like "AM 10 30") need a longer serial than three-letter ones.
      return letters.length === 3 || last.length >= 3;
    },
  },
  {
    // UK current-style plate: AB12 CDE.
    category: "Licence plate",
    regex: /(?<![A-Za-z0-9])[A-Z]{2}\d{2} [A-Z]{3}(?![A-Za-z0-9])/g,
    confidence: "Heuristic",
    validate: (value) => !NOT_PLATE_LETTERS.has(value.slice(0, 2)) && !NOT_PLATE_LETTERS.has(value.slice(-3)),
  },
  {
    // Short Pakistani format LEB-1234 / ABC 123 collides with codes and currencies, so it needs vehicle context nearby.
    category: "Licence plate",
    regex: /(?<![A-Za-z0-9])[A-Z]{3}[ -]\d{3,4}(?![A-Za-z0-9])/g,
    confidence: "Heuristic",
    validate: (value, { text, start, end }) => {
      const letters = value.slice(0, 3);
      if (NOT_PLATE_LETTERS.has(letters)) return false;
      if (/^(19|20)\d{2}$/.test(value.slice(4))) return false;
      return VEHICLE_CONTEXT.test(text.slice(Math.max(0, start - 70), Math.min(text.length, end + 70)));
    },
  },
];

