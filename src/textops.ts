/** Pure text operations of the Edit menu. */

/** Line up the same operators of neighbouring lines: ports, generics, signals, assignments and maps. */
export function align(lines: string[], comment: string): string[] {
  const split = (s: string): { code: string; note: string } => {
    let quote = false;
    for (let i = 0; i < s.length; i++) { if (s[i] === '"') quote = !quote; else if (!quote && s.startsWith(comment, i)) return { code: s.slice(0, i), note: s.slice(i) }; }
    return { code: s, note: "" };
  };
  const at = (code: string, op: RegExp): number => {
    // Outside of strings and brackets which open on this line; the first one counts.
    const flat = code.replace(/"[^"]*"/g, (m) => "x".repeat(m.length)).replace(/'.'/g, "xxx").replace(/^(\s*)(.*?:\s*\w+\s*)?((generic|port)\s+(map\s*)?)?\(/i, (m) => m.slice(0, -1) + " ");
    let depth = 0;
    for (let i = 0; i < flat.length; i++) { if (/[([{]/.test(flat[i])) depth++; else if (/[)\]}]/.test(flat[i])) depth = Math.max(0, depth - 1); else if (!depth) { op.lastIndex = i; if (op.test(flat)) return i; } }
    return -1;
  };
  let parts = lines.map(split);
  for (const op of [/:(?![=:])/y, /=>/y, /<=/y, /:=|(?<![<>=!:])=(?![=>])/y]) {
    const pos = parts.map((p) => at(p.code, op)), used = pos.filter((p) => p >= 0);
    if (used.length < 2) continue;
    const width = Math.max(...parts.map((p, i) => (pos[i] < 0 ? 0 : p.code.slice(0, pos[i]).trimEnd().length)));
    parts = parts.map((p, i) => (pos[i] < 0 ? p : { ...p, code: `${p.code.slice(0, pos[i]).trimEnd().padEnd(width)} ${p.code.slice(pos[i])}` }));
  }
  const noted = parts.filter((p) => p.note && p.code.trim());
  const width = Math.max(0, ...noted.map((p) => p.code.trimEnd().length));
  return parts.map((p) => (p.note && p.code.trim() && noted.length > 1 ? `${p.code.trimEnd().padEnd(width)} ${p.note}` : p.code + p.note));
}

/** Numbers for the column editor. */
export function series(count: number, start: number, step: number, base: 2 | 8 | 10 | 16, zeros: boolean): string[] {
  const all = Array.from({ length: count }, (_, i) => start + i * step), text = all.map((n) => (n < 0 ? "-" : "") + Math.abs(n).toString(base).toUpperCase());
  const width = Math.max(...text.map((s) => s.length));
  return zeros ? text.map((s) => (s[0] === "-" ? "-" + s.slice(1).padStart(width - 1, "0") : s.padStart(width, "0"))) : text;
}
