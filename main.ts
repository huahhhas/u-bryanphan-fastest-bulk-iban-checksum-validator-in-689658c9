// Fastest Bulk IBAN Checksum Validator in Node.
//
// Reads /input/<id>.in (one candidate IBAN per line) and writes
// "<CC> VALID" / "<CC> INVALID" (or "XX INVALID" when the first two
// non-space characters are not both ASCII letters) per line to
// /output/<id>.out. With file arguments it reads/writes those instead,
// and with no arguments and no /input it uses stdin/stdout, so the
// brief's sample check works locally.
//
// Rule: strip spaces, upper-case; valid iff 15..34 chars, matching
// /^[A-Z]{2}\d{2}[A-Z0-9]+$/, and the rearranged number (first four
// chars moved to the end, A-Z replaced by 10-35) is 1 mod 97.
//
// Strategy (least CPU):
//  - One pass over the raw Buffer; no strings, no regex, no BigInt.
//  - The first four characters are handled in a short prefix phase;
//    the body then runs in a tight loop with no position checks.
//  - The rearranged value is body * 10^6 + prefix, because the prefix
//    (two letters + two check digits) expands to exactly six digits.
//    10^6 mod 97 = 27, so validity is (body mod 97) * 27 + prefix
//    being 1 mod 97 -- the prefix never has to wait for the body.
//  - The body accumulator is reduced mod 97 only once it reaches
//    9e13: below that, one more step (x100 + 35 at most) stays under
//    2^53, so every intermediate is an exact integer and divisions
//    happen roughly once per 6 letters / 14 digits instead of per
//    character.
//  - Digit pairs are consumed together (one x100 step), the line
//    length is derived from the byte span minus its spaces instead of
//    counting every character, and answers are written as bytes into
//    a preallocated Buffer.
const fs = require('node:fs');

function validate(buf) {
  const n = buf.length;
  let out = Buffer.allocUnsafe(n + 16);
  let p = 0; // write position in out
  let i = 0; // read position in buf

  while (i < n) {
    const lineStart = i;
    // Prefix phase: first four non-space characters of the line.
    let pos = 0;
    let spaces = 0;
    let bad = 0;
    let cc0 = 88; // 'X'
    let cc1 = 88;
    let ccOk = 0;
    let firstLetter = 0;
    let prefix = 0;
    let ended = 0; // line ended (newline/EOF) inside the prefix
    while (pos < 4) {
      if (i >= n) { ended = 1; break; }
      const b = buf[i++];
      if (b === 32) { spaces++; continue; } // space
      if (b === 10) { ended = 1; break; } // newline
      if (b >= 65 && b <= 90) { // A-Z
        if (pos === 0) { cc0 = b; firstLetter = 1; }
        else if (pos === 1) { cc1 = b; ccOk = firstLetter; }
        else bad = 1; // letter in the check digits
        prefix = prefix * 100 + (b - 55);
      } else if (b >= 97 && b <= 122) { // a-z
        if (pos === 0) { cc0 = b - 32; firstLetter = 1; }
        else if (pos === 1) { cc1 = b - 32; ccOk = firstLetter; }
        else bad = 1;
        prefix = prefix * 100 + (b - 87);
      } else if (b >= 48 && b <= 57) { // 0-9
        if (pos < 2) bad = 1; // digit where a country letter belongs
        prefix = prefix * 10 + (b - 48);
      } else {
        bad = 1; // punctuation or a non-ASCII byte
      }
      pos++;
    }

    let valid = 0;
    if (!ended) {
      // Body phase: everything after the first four characters.
      let acc = 0;
      let nl = 0;
      while (i < n) {
        const b = buf[i++];
        if (b >= 48 && b < 58) { // digit, the common case
          const b2 = buf[i];
          if (b2 >= 48 && b2 < 58) { // digit pair: one x100 step
            i++;
            acc = acc * 100 + (b - 48) * 10 + (b2 - 48);
          } else {
            acc = acc * 10 + (b - 48);
          }
          if (acc >= 9e13) acc %= 97;
        } else if (b >= 65 && b < 91) { // A-Z
          acc = acc * 100 + (b - 55);
          if (acc >= 9e13) acc %= 97;
        } else if (b === 32) { // space
          spaces++;
        } else if (b === 10) { // newline: end of line
          nl = 1;
          break;
        } else if (b >= 97 && b < 123) { // a-z
          acc = acc * 100 + (b - 87);
          if (acc >= 9e13) acc %= 97;
        } else {
          bad = 1;
        }
      }
      // Non-space characters on the line. (A non-ASCII letter counts
      // as several bytes here, but such a line is already bad.)
      const len = i - lineStart - spaces - nl;
      if (bad === 0 && len >= 15 && len <= 34 &&
          ((acc % 97) * 27 + prefix) % 97 === 1) {
        valid = 1;
      }
    }

    if (p + 11 > out.length) {
      const bigger = Buffer.allocUnsafe(out.length * 2 + 1024);
      out.copy(bigger);
      out = bigger;
    }
    out[p] = ccOk ? cc0 : 88;
    out[p + 1] = ccOk ? cc1 : 88;
    out[p + 2] = 32;
    if (valid) { // "VALID\n"
      out[p + 3] = 86; out[p + 4] = 65; out[p + 5] = 76;
      out[p + 6] = 73; out[p + 7] = 68; out[p + 8] = 10;
      p += 9;
    } else { // "INVALID\n"
      out[p + 3] = 73; out[p + 4] = 78; out[p + 5] = 86; out[p + 6] = 65;
      out[p + 7] = 76; out[p + 8] = 73; out[p + 9] = 68; out[p + 10] = 10;
      p += 11;
    }
  }
  return out.subarray(0, p);
}

let inPath = null;
let outPath = null;
if (process.argv[2]) {
  inPath = process.argv[2];
  outPath = process.argv[3] || null;
} else {
  try {
    const name = fs.readdirSync('/input')[0];
    if (name) {
      inPath = '/input/' + name;
      outPath = '/output/' + name.replace(/\.in$/, '.out');
    }
  } catch (e) { /* no /input locally: fall through to stdin */ }
}

const input = inPath ? fs.readFileSync(inPath) : fs.readFileSync(0);
const output = validate(input);
if (outPath) {
  if (outPath.startsWith('/output/')) {
    try { fs.mkdirSync('/output'); } catch (e) { /* already there */ }
  }
  fs.writeFileSync(outPath, output);
} else {
  fs.writeSync(1, output);
}
