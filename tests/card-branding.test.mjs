import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { analyze } = require('../card/lib/analysis.js');
const { renderCard, ALL_STYLES } = require('../card/render/card.js');
const { renderReceiptMarkdown } = require('../card/render/receipt-md.js');
const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'golden-world');

test('cards and receipts use CodeMap branding without external links', async () => {
  const { snapshot } = await analyze({ repoRoot: fixture });
  for (const style of ALL_STYLES) {
    const svg = renderCard({ snapshot, style, repo: 'example/codemap', pin: true });
    assert.match(svg, /codemap/i, style);
    assert.doesNotMatch(svg, /<a\s/i, style);
  }
  const receipt = renderReceiptMarkdown({ snapshot, repo: 'example/codemap' });
  assert.match(receipt, /powered by codemap/i);
  assert.doesNotMatch(receipt, /https?:\/\//i);
});