const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanNews, cleanPage, visiblePosts } = require('../src/lib/provincial');

const post = { date: '2026-12-26', title: 'มะม่วง', url: 'https://example.com' };
test('keeps legacy news and stores all provincial categories', () => {
  assert.deepEqual(cleanNews([post]), [post]);
  const news = ['news', 'product', 'urgent', 'event', 'transport'].map(kind => ({ ...post, kind, until: '2026-12-28' }));
  const draft = cleanPage({ news, published: true });
  assert.equal(draft.published, undefined);
  assert.deepEqual(draft.news.map(n => n.kind || 'news').sort(), news.map(n => n.kind).sort());
});
test('rejects unknown category, unsafe link and invalid expiry', () => {
  for (const bad of [{ kind: 'urgent' }, { kind: 'other' }, { date: '2026-02-29' }, { until: '2026-12-25' }, { url: 'javascript:void(0)' }]) {
    assert.throws(() => cleanNews([{ ...post, ...bad }]), err => err.status === 400);
  }
});
test('expires urgent posts and ended events after midnight Bangkok time', () => {
  const list = [post, { ...post, kind: 'urgent', until: post.date }, { ...post, kind: 'event' }];
  assert.equal(visiblePosts(list, Date.parse('2026-12-26T16:59:59Z')).length, 3);
  assert.deepEqual(visiblePosts(list, Date.parse('2026-12-26T17:00:00Z')), [post]);
});
