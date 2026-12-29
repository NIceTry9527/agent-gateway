// Unified redaction layer. Every log line / panel payload / export passes here.
const PATTERNS = [
  [/(Bearer\s+)[A-Za-z0-9._\-]+/gi, '$1***'],
  [/(sk-[A-Za-z0-9]{8})[A-Za-z0-9._\-]*/g, '$1***'],
  [/((?:api[_-]?key|authorization|cookie|token|sign|secret|password)["'\s:=]+)[^"'\s,}&]+/gi, '$1***'],
  [/([?&](?:token|sign|expires|key|signature)=)[^&\s"']+/gi, '$1***'],
  [/([A-Za-z]:\\Users\\)[^\\\s"']+/g, '$1***'],
  [/(\/(?:home|Users)\/)[^\/\s"']+/g, '$1***'],
];
// Personal-data patterns shared by redaction and the pre-send audit.
// Order matters: longer / more specific first.
export const SENSITIVE_PATTERNS = [
  ['id-card', /\b[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b/g],
  ['bank-card', /\b\d{16,19}\b/g],
  ['phone', /(?<!\d)1[3-9]\d{9}(?!\d)/g],
  ['email', /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g],
];
export function redactSensitive(text) {
  let out = redact(String(text ?? ''));
  for (const [, re] of SENSITIVE_PATTERNS) out = out.replace(re, '***');
  return out;
}
export function redact(value) {
  if (typeof value === 'string') {
    let out = value;
    for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
    return out;
  }
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = /key|token(?!s)|secret|password|authorization|cookie/i.test(k) ? '***' : redact(v); // 'tokens'/'maxOutputTokens' are counts, not secrets
    }
    return out;
  }
  return value;
}
export function log(...args) {
  console.log(new Date().toISOString(), ...args.map(a => typeof a === 'string' ? redact(a) : JSON.stringify(redact(a))));
}
