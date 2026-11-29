export interface Normalize {
  caseSensitive: boolean;
  collapseWhitespace: boolean;
  numbers: boolean;
}

const NUMBER = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;

/** Normalises text for comparison: line endings (CRLF and CR become LF), trim, optional whitespace collapse, case folding, and numbers by value. */
export function normalizeText(s: string, n: Normalize): string {
  let r = s.replace(/\r\n?/g, '\n').trim();
  if (n.collapseWhitespace) r = r.replace(/\s+/g, ' ');
  if (n.numbers) r = r.replace(NUMBER, (m) => String(parseFloat(m.replace(/,/g, ''))));
  return n.caseSensitive ? r : r.toLowerCase();
}

export const short = (s: string, n = 80): string => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n)}...` : one;
};

/**
 * Finds a JSON value in an answer: the whole text, a ```json fence, or the first balanced {...} block.
 * Returns undefined when nothing parses.
 */
export function extractJson(text: string): unknown {
  const t = text.trim();
  const tryParse = (s: string): unknown => {
    try {
      return JSON.parse(s);
    } catch {
      return undefined;
    }
  };
  const whole = tryParse(t);
  if (whole !== undefined) return whole;
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  if (fence?.[1]) {
    const f = tryParse(fence[1].trim());
    if (f !== undefined) return f;
  }
  for (let start = t.indexOf('{'); start !== -1; start = t.indexOf('{', start + 1)) {
    let depth = 0;
    let inStr = false;
    for (let i = start; i < t.length; i++) {
      const c = t[i];
      if (inStr) {
        if (c === '\\') i++;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) {
        const v = tryParse(t.slice(start, i + 1));
        if (v !== undefined) return v;
        break;
      }
    }
  }
  return undefined;
}
