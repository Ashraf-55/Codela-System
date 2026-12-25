import { describe, expect, it } from 'vitest';
import { toPg } from '../../../packages/db/src/pg-dialect';

describe('SQLite statements in PostgreSQL words', () => {
  it('numbers parameters and leaves string literals alone', () => {
    expect(toPg("select `a` from t where b = ? and c = '?' and d = ?", [1, 'x'])).toBe(`select "a" from t where b = $1 and c = '?' and d = $2`);
  });
  it('reads JSON as text or number according to how it is used', () => {
    expect(toPg("select sum(json_extract(data, '$.amount')) from r where json_extract(data, '$.status') = ?", ['paid']))
      .toBe("select sum(json_num(data, '$.amount')) from r where json_txt(data, '$.status') = $1");
  });
  it('keeps camelCase aliases', () => {
    expect(toPg("select x as lastDate from t where lastDate < ?", ['2026'])).toBe('select x as "lastDate" from t where "lastDate" < $1');
  });
});
