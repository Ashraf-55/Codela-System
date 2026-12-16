import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/**
 * P1-9 (TD-7): one source of truth for the documentation. docs/README.md lists every current document, the old status
 * reports that contradicted each other live in docs/archive/ (moved, not deleted), and no Markdown link points nowhere.
 */
const ROOT = join(__dirname, '..', '..', '..');
const md = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? (['node_modules', '.git', 'evidence', '.next'].includes(e.name) ? [] : md(join(dir, e.name))) : e.name.endsWith('.md') ? [join(dir, e.name)] : []);
const OLD_REPORTS = ['COMPLETION_STATUS', 'FINAL_REPORT', 'REMAINING_GAPS', 'PROJECT_AUDIT', 'IMPLEMENTATION_PROGRESS', 'IMPLEMENTATION_PLAN', 'TASKS', 'SUPER_ADMIN_COMPLETION_REPORT', 'BROWSER_TESTING_REPORT', 'WEBSITE_BUILDER_AUDIT', 'SECURITY_AUDIT'];

describe('documentation', () => {
  it('docs/README.md is the index: every current document in docs/ is listed', () => {
    const index = join(ROOT, 'docs/README.md'); expect(existsSync(index), 'docs/README.md').toBe(true);
    const text = readFileSync(index, 'utf8');
    const current = md(join(ROOT, 'docs')).map((f) => relative(join(ROOT, 'docs'), f).split('\\').join('/')).filter((f) => f !== 'README.md' && !f.startsWith('archive/'));
    expect(current.filter((f) => !text.includes(`](${f})`) && !text.includes(`](./${f})`)), 'missing from the index').toEqual([]);
  });

  it('the old status reports are in docs/archive/, not next to the current documents', () => {
    for (const r of OLD_REPORTS) { expect(existsSync(join(ROOT, `docs/${r}.md`)), `docs/${r}.md`).toBe(false); expect(existsSync(join(ROOT, `docs/archive/${r}.md`)), `docs/archive/${r}.md`).toBe(true); }
  });

  it('no relative Markdown link points to a missing file', () => {
    const broken: string[] = [];
    for (const f of [...md(join(ROOT, 'docs')), join(ROOT, 'README.md'), ...md(join(ROOT, 'deliverables'))]) {
      if (f.includes(`${join('docs', 'archive')}`)) continue; // archived reports are kept as they were written
      for (const m of readFileSync(f, 'utf8').matchAll(/\]\(([^)\s#]+)(#[^)]*)?\)/g)) {
        const target = m[1]; if (/^(https?:|mailto:)/.test(target)) continue;
        if (!existsSync(resolve(dirname(f), decodeURI(target)))) broken.push(`${relative(ROOT, f)} -> ${target}`);
      }
    }
    expect(broken).toEqual([]);
  });
});
