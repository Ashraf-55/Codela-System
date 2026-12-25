import { describe, expect, it } from 'vitest';
import { anomaliesOf } from '../src/products/business-insights';

describe('business insights: anomalies', () => {
  const prev = { revenue: 1000, expenses: 500, collected: 800 };
  it('flags a 30% move, and judges a drop only after the period ended', () => {
    const cur = { revenue: 600, expenses: 700, collected: 800 };
    expect(anomaliesOf(cur, prev, true).map((a) => [a.metric, a.changePct])).toEqual([['revenue', -40], ['expenses', 40]]);
    expect(anomaliesOf(cur, prev, false).map((a) => a.metric)).toEqual(['expenses']);
    expect(anomaliesOf(cur, { revenue: 0, expenses: 0, collected: 0 }, true)).toEqual([]);
  });
});
