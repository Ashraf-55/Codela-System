/** H-5 stage 2: the statements drizzle and store.ts write for SQLite, in PostgreSQL's words. One place, so no query is written twice. */

/** End index of the parenthesis opened at `open`, skipping string literals. */
function closing(s: string, open: number) {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === "'") { i = s.indexOf("'", i + 1); continue; }
    if (s[i] === '(') depth++; else if (s[i] === ')' && --depth === 0) return i;
  }
  return s.length - 1;
}

export function toPg(sqlText: string, params: unknown[]): string {
  let s = sqlText.replace(/`([^`]*)`/g, '"$1"');
  // number the placeholders first, so their JavaScript types can steer the casts below
  let n = 0; s = s.replace(/'(?:[^']|'')*'|\?/g, (m) => (m === '?' ? `$${++n}` : m));
  const numeric = (ref: string | undefined) => !!ref && typeof params[Number(ref) - 1] === 'number';
  const inSum: [number, number][] = [...s.matchAll(/\b(sum|avg)\s*\(/gi)].map((m) => [m.index, closing(s, m.index + m[0].length - 1)]);
  let out = ''; let last = 0;
  for (const m of s.matchAll(/json_extract\s*\(/gi)) {
    if (m.index < last) continue;
    const end = closing(s, m.index + m[0].length - 1);
    const args = s.slice(m.index + m[0].length, end); const after = s.slice(end + 1); const before = s.slice(0, m.index);
    // a comparison with text (a literal, a string parameter, or a list) keeps the value as text, even inside sum()
    const isText = /^\s*(not\s+)?in\s*\(/i.test(after) || /^\s*(=|<>|!=)\s*'/.test(after)
      || typeof params[Number(after.match(/^\s*(?:=|<>|!=|<=?|>=?)\s*\$(\d+)/)?.[1] ?? NaN) - 1] === 'string';
    const isNum = !isText && (inSum.some(([a, b]) => m.index > a && m.index < b)
      || /^\s*(?:=|<>|!=|<=?|>=?)\s*-?\d/.test(after)
      || numeric(after.match(/^\s*(?:=|<>|!=|<=?|>=?)\s*\$(\d+)/)?.[1]) || numeric(before.match(/\$(\d+)\s*(?:=|<>|!=|<=?|>=?)\s*$/)?.[1])
      || /^\s*[-+*/]/.test(after) || /[-+*]\s*(coalesce\(\s*)?$/i.test(before) || (/coalesce\(\s*$/i.test(before) && /^\s*,\s*0\s*\)/.test(after)));
    const call = `${isNum ? 'json_num' : 'json_txt'}(${args})`;
    const order = /order by\s+(?:[^()]*,\s*)?$/i.test(before) ? after.match(/^\s*(asc|desc)\b/i)?.[1]?.toLowerCase() : undefined;
    // SQLite orders numbers numerically, then text by bytes, with NULL first ascending and last descending
    out += s.slice(last, m.index) + (order ? `json_num(${args}) ${order} nulls ${order === 'asc' ? 'first' : 'last'}, json_txt(${args}) collate "C"` : call);
    last = end + 1;
  }
  s = out + s.slice(last);
  // PostgreSQL folds unquoted names to lower case: keep camelCase column aliases, and every later use of them, as written
  const aliases = new Set([...s.matchAll(/\bas\s+([a-z]+[A-Z]\w*)/g)].map((m) => m[1]!));
  for (const a of aliases) s = s.replace(new RegExp(`'(?:[^']|'')*'|"[^"]*"|(?<![\\w$])${a}\\b`, 'g'), (m) => (m === a ? `"${a}"` : m));
  return s
    // PostgreSQL wants bare column names in a conflict target
    .replace(/on conflict \(([^)]*)\)/gi, (_m, cols: string) => `on conflict (${cols.replace(/"\w+"\./g, '')})`)
    .replace(/\bjson_each\s*\(/gi, 'jsonb_each_value(')
    .replace(/\bmax\s*\(\s*0\s*,/gi, 'greatest(0,')
    // SQLite's unary + is only a hint to skip an index
    .replace(/(\b(?:where|and|or)\s+|\()\+(?="\w+")/gi, '$1')
    // one plain ILIKE per search word (up to 6), which a trigram index can answer
    .replace(/\bsearch_fts match (\$\d+)/gi, (_m, p: string) => `(fts_keywords ilike fts_like(${p}, 1)${[2, 3, 4, 5, 6].map((i) => ` and (fts_like(${p}, ${i}) is null or fts_keywords ilike fts_like(${p}, ${i}))`).join('')})`)
    .replace(/(?<!\w)like\b/gi, 'ilike'); // SQLite's LIKE ignores case
}
