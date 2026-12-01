// Checksum validators. Real identifiers carry check digits, so validating them removes most false positives
// (a random 16-digit number passes Luhn only 1 time in 10; a random 12-digit number passes Verhoeff 1 in 10, etc).

const digitsOf = (value: string) => value.replace(/\D/g, "");

/** Luhn mod-10 check, used by payment cards and Canadian SINs. */
export function luhnValid(value: string): boolean {
  const digits = digitsOf(value);
  if (digits.length < 2) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (double) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Payment card number: 14-19 digits, Luhn-valid, with a known issuer prefix. */
export function cardNumberValid(value: string): boolean {
  const d = digitsOf(value);
  if (d.length < 14 || d.length > 19) return false;
  if (/^(\d)\1+$/.test(d)) return false; // 0000..., 1111...
  if (!luhnValid(d)) return false;
  return cardIssuer(d) !== null;
}

export function cardIssuer(d: string): string | null {
  const n2 = Number(d.slice(0, 2));
  const n3 = Number(d.slice(0, 3));
  const n4 = Number(d.slice(0, 4));
  const n6 = Number(d.slice(0, 6));
  if (d[0] === "4" && [16, 18, 19].includes(d.length)) return "Visa";
  if (((n2 >= 51 && n2 <= 55) || (n4 >= 2221 && n4 <= 2720)) && d.length === 16) return "Mastercard";
  if ((n2 === 34 || n2 === 37) && d.length === 15) return "American Express";
  if ((n4 === 6011 || n2 === 65 || (n3 >= 644 && n3 <= 649) || (n6 >= 622126 && n6 <= 622925)) && d.length >= 16) return "Discover";
  if (n4 >= 3528 && n4 <= 3589 && d.length >= 16) return "JCB";
  if (((n3 >= 300 && n3 <= 305) || n2 === 36 || n2 === 38 || n2 === 39) && d.length >= 14 && d.length <= 19) return "Diners Club";
  if (n2 === 62 && d.length >= 16) return "UnionPay";
  if ((n2 === 50 || (n2 >= 56 && n2 <= 69)) && d.length >= 16) return "Maestro/RuPay";
  return null;
}

// Verhoeff algorithm (Aadhaar numbers).
const VERHOEFF_D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const VERHOEFF_P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

export function verhoeffValid(value: string): boolean {
  const d = digitsOf(value);
  if (!d) return false;
  let c = 0;
  const reversed = d.split("").reverse();
  for (let i = 0; i < reversed.length; i++) c = VERHOEFF_D[c][VERHOEFF_P[i % 8][Number(reversed[i])]];
  return c === 0;
}

export function aadhaarValid(value: string): boolean {
  const d = digitsOf(value);
  return d.length === 12 && /^[2-9]/.test(d) && !/^(\d)\1+$/.test(d) && verhoeffValid(d);
}

/** US Social Security Number structure rules (no 000/666/9xx area, no 00 group, no 0000 serial). */
export function ssnValid(value: string): boolean {
  const d = digitsOf(value);
  if (d.length !== 9) return false;
  const area = Number(d.slice(0, 3));
  const group = Number(d.slice(3, 5));
  const serial = Number(d.slice(5));
  if (area === 0 || area === 666 || area >= 900 || group === 0 || serial === 0) return false;
  return true;
}

/** Chinese resident ID (18 chars): ISO 7064 mod 11-2 check character. */
export function chinaIdValid(value: string): boolean {
  const s = value.replace(/\s/g, "").toUpperCase();
  if (!/^\d{17}[\dX]$/.test(s)) return false;
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const check = "10X98765432";
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += Number(s[i]) * weights[i];
  return check[sum % 11] === s[17];
}

/** Spanish DNI / NIE: control letter is the number mod 23. */
export function spanishIdValid(value: string): boolean {
  const s = value.replace(/[\s-]/g, "").toUpperCase();
  const letters = "TRWAGMYFPDXBNJZSQVHLCKE";
  let m = /^(\d{8})([A-Z])$/.exec(s);
  if (m) return letters[Number(m[1]) % 23] === m[2];
  m = /^([XYZ])(\d{7})([A-Z])$/.exec(s);
  if (m) return letters[Number(`${"XYZ".indexOf(m[1])}${m[2]}`) % 23] === m[3];
  return false;
}

/** Turkish national ID (TC Kimlik No): two check digits. */
export function turkishIdValid(value: string): boolean {
  const d = digitsOf(value);
  if (!/^[1-9]\d{10}$/.test(d)) return false;
  const n = d.split("").map(Number);
  const odd = n[0] + n[2] + n[4] + n[6] + n[8];
  const even = n[1] + n[3] + n[5] + n[7];
  const d10 = (((odd * 7 - even) % 10) + 10) % 10;
  const d11 = n.slice(0, 10).reduce((a, b) => a + b, 0) % 10;
  return n[9] === d10 && n[10] === d11;
}

/** Canadian SIN: nine digits, Luhn-valid, first digit not 0 or 8. */
export function sinValid(value: string): boolean {
  const d = digitsOf(value);
  return d.length === 9 && !/^[08]/.test(d) && luhnValid(d);
}

/** Indian PAN: fourth character encodes the holder type. */
export function panValid(value: string): boolean {
  return /^[A-Z]{3}[ABCFGHLJPT][A-Z]\d{4}[A-Z]$/.test(value.toUpperCase());
}
