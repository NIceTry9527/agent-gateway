// Unified redaction layer. Every log line / panel payload / export passes here.
const PATTERNS = [
  [/(Bearer\s+)[A-Za-z0-9._\-]+/gi, '$1***'],
  [/(sk-[A-Za-z0-9]{8})[A-Za-z0-9._\-]*/g, '$1***'],
  [/((?:api[_-]?key|authorization|cookie|token|sign|secret|password)["'\s:=]+)[^"'\s,}&]+/gi, '$1***'],
  [/([?&](?:token|sign|expires|key|signature)=)[^&\s"']+/gi, '$1***'],
  [/([A-Za-z]:\\Users\\)[^\\\s"']+/g, '$1***'],
  [/(\/(?:home|Users)\/)[^\/\s"']+/g, '$1***'],
];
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
      out[k] = /key|token|secret|password|authorization|cookie/i.test(k) ? '***' : redact(v);
    }
    return out;
  }
  return value;
}
export function log(...args) {
  console.log(new Date().toISOString(), ...args.map(a => typeof a === 'string' ? redact(a) : JSON.stringify(redact(a))));
}
