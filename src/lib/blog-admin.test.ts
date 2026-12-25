import assert from 'node:assert/strict';
import test from 'node:test';
// @ts-expect-error Node type stripping needs the explicit .ts extension.
import { isValidBlogUrl, previewSaveStatus, validateBlogBlocks, validateBlogSnapshot } from './blog-admin.ts';

/**
 * Run with: node --test src/lib/blog-admin.test.ts
 * (Node type stripping; no test framework is installed in this repo.)
 */

const text = (value: string) => [{ type: 'text', text: value, styles: {} }];

test('blog URL rule accepts https and site-relative, rejects unsafe URLs', () => {
  assert.equal(isValidBlogUrl(''), true);
  assert.equal(isValidBlogUrl('https://example.com/a?b=1#top'), true);
  assert.equal(isValidBlogUrl('https://cdn.example.co.uk:8443/img.png'), true);
  assert.equal(isValidBlogUrl('/blog/some-post'), true);
  assert.equal(isValidBlogUrl('/'), true);
  for (const bad of [
    'http://example.com',
    'javascript:alert(1)',
    'data:text/html;base64,PHNjcmlwdD4=',
    '//evil.example/path',
    'https://user:pass@example.com/',
    'https://user@example.com/',
    'https://example.com\\@evil.example/',
    '/\\evil.example',
    'https://example.com/a b',
    'https://example.com/<script>',
    'mailto:someone@example.com',
    'example.com/no-scheme',
  ]) {
    assert.equal(isValidBlogUrl(bad), false, bad);
  }
});

test('blog URL rule rejects private and reserved https destinations', () => {
  for (const good of [
    'https://8.8.8.8/dns',
    'https://[2606:4700:4700::1111]/dns',
    'https://blog.jpsmartsolutions.com/post',
  ]) {
    assert.equal(isValidBlogUrl(good), true, good);
  }
  for (const bad of [
    'https://localhost/admin',
    'https://localhost./admin',
    'https://app.localhost/admin',
    'https://printer.local/',
    'https://db.internal/',
    'https://intranet/',
    'https://127.0.0.1/admin',
    'https://127.1/admin',
    'https://2130706433/admin',
    'https://0x7f000001/admin',
    'https://0177.0.0.1/admin',
    'https://10.0.0.5/',
    'https://172.16.0.1/',
    'https://192.168.1.1/',
    'https://169.254.169.254/latest/meta-data/',
    'https://100.64.0.1/',
    'https://0.0.0.0/',
    'https://[::1]/',
    'https://[fe80::1]/',
    'https://[fd00::1]/',
    'https://[::ffff:127.0.0.1]/',
    'https://[::ffff:7f00:1]/',
    'https://example.com:0/',
    'https://example.com:99999/',
    'https://-bad-.example.com/',
    'https://bad_host.example.com/',
  ]) {
    assert.equal(isValidBlogUrl(bad), false, bad);
  }
});

test('version snapshot validation is strict about shape and fields', () => {
  const snapshot = {
    title: 'Post',
    slug: 'post',
    excerpt: 'Excerpt',
    category: 'General',
    author: 'JP Smart Solutions Ltd',
    cover_image: 'https://cdn.example.com/cover.png',
    cover_alt: '',
    seo_title: '',
    seo_description: '',
    status: 'draft',
    published_at: null,
    tags: ['etap'],
    series: '',
    series_order: null,
    faq: [{ question: 'Q?', answer: 'A.' }],
    reference_links: [{ label: 'Guide', url: 'https://example.com/guide' }],
    cta_label: '',
    cta_url: '',
    author_title: '',
    author_bio: '',
    author_avatar_url: '',
    author_url: '',
    focus_keyword: '',
    canonical_url: '',
    noindex: false,
    og_title: '',
    og_description: '',
    og_image_url: '',
    blocks: [{ type: 'paragraph', content: text('Hello'), children: [] }],
  };
  assert.equal(validateBlogSnapshot(snapshot), null);
  const bad: unknown[] = [
    { ...snapshot, extra: 'field' },
    { ...snapshot, title: 42 },
    { ...snapshot, title: 'x'.repeat(301) },
    { ...snapshot, slug: 'Not A Slug' },
    { ...snapshot, status: 'live' },
    { ...snapshot, published_at: 'not a date' },
    { ...snapshot, noindex: 'yes' },
    { ...snapshot, series_order: -1 },
    { ...snapshot, tags: ['ok', ''] },
    { ...snapshot, faq: [{ question: 'Q?', answer: 'A.', onclick: 'x' }] },
    { ...snapshot, reference_links: [{ label: 'x', url: 'https://127.0.0.1/' }] },
    { ...snapshot, cover_image: 'https://169.254.169.254/' },
    { ...snapshot, blocks: [{ type: 'paragraph', content: { evil: true } }] },
    Object.fromEntries(Object.entries(snapshot).filter(([key]) => key !== 'blocks')),
  ];
  for (const value of bad) {
    assert.notEqual(validateBlogSnapshot(value), null, JSON.stringify(value).slice(0, 120));
  }
});

test('preview save status never publishes, schedules or unpublishes', () => {
  assert.equal(previewSaveStatus(null), 'draft');
  assert.equal(previewSaveStatus('draft'), 'draft');
  assert.equal(previewSaveStatus('in_review'), 'in_review');
  assert.equal(previewSaveStatus('approved'), 'approved');
  assert.equal(previewSaveStatus('scheduled'), 'scheduled');
  assert.equal(previewSaveStatus('archived'), 'archived');
  // Null means: do not save at all, preview the stored post.
  assert.equal(previewSaveStatus('published'), null);
  assert.equal(previewSaveStatus('trash'), null);
});

test('legitimate BlockNote content validates', () => {
  const blocks = [
    {
      id: 'a1',
      type: 'heading',
      props: { level: 2, textAlignment: 'left', backgroundColor: 'default', textColor: 'default' },
      content: text('Heading'),
      children: [],
    },
    {
      id: 'a2',
      type: 'paragraph',
      props: { textAlignment: 'left', backgroundColor: 'default', textColor: 'default' },
      content: [
        { type: 'text', text: 'See ', styles: { bold: true } },
        {
          type: 'link',
          href: 'https://example.com/guide',
          content: text('the guide'),
        },
        {
          type: 'link',
          href: '/courses',
          content: text('courses'),
        },
      ],
      children: [
        {
          id: 'a3',
          type: 'bulletListItem',
          props: { textAlignment: 'left' },
          content: text('Nested item'),
          children: [],
        },
      ],
    },
    {
      id: 'a4',
      type: 'image',
      props: {
        url: 'https://cdn.example.com/pic.png',
        caption: 'A picture',
        name: 'pic.png',
        previewWidth: 640,
        textAlignment: 'center',
        backgroundColor: 'default',
      },
      children: [],
    },
    { id: 'a5', type: 'video', props: { url: '/media/clip.mp4', caption: '' }, children: [] },
    { id: 'a6', type: 'file', props: { url: '', name: '', caption: '' }, children: [] },
    { id: 'a7', type: 'divider', props: {}, children: [] },
    {
      id: 'a8',
      type: 'table',
      props: { textColor: 'default' },
      content: {
        type: 'tableContent',
        columnWidths: [120, null],
        headerRows: 1,
        rows: [
          {
            cells: [
              text('Name'),
              {
                type: 'tableCell',
                props: { colspan: 1, rowspan: 1, backgroundColor: 'gray' },
                content: [
                  {
                    type: 'link',
                    href: 'https://example.com',
                    content: text('Example'),
                  },
                ],
              },
            ],
          },
        ],
      },
      children: [],
    },
    {
      id: 'a9',
      type: 'codeBlock',
      props: { language: 'typescript' },
      content: text('const x = 1;'),
      children: [],
    },
    {
      id: 'a10',
      type: 'checkListItem',
      props: { checked: true, textAlignment: 'left' },
      content: text('Done'),
      children: [],
    },
  ];
  assert.equal(validateBlogBlocks(blocks), null);
});

test('unsafe block URLs and types are rejected', () => {
  const cases: unknown[] = [
    // Link hrefs inside paragraph text.
    [
      {
        type: 'paragraph',
        content: [
          { type: 'link', href: 'javascript:alert(1)', content: text('x') },
        ],
        children: [],
      },
    ],
    [
      {
        type: 'paragraph',
        content: [
          { type: 'link', href: '//evil.example', content: text('x') },
        ],
        children: [],
      },
    ],
    [
      {
        type: 'paragraph',
        content: [
          { type: 'link', href: 'https://user:pass@example.com', content: text('x') },
        ],
        children: [],
      },
    ],
    // Media URLs.
    [{ type: 'image', props: { url: 'data:image/svg+xml;base64,PHN2Zz4=' }, children: [] }],
    [{ type: 'video', props: { url: 'http://example.com/clip.mp4' }, children: [] }],
    [{ type: 'audio', props: { url: 'https://example.com\\@evil.example/a.mp3' }, children: [] }],
    [{ type: 'file', props: { url: '/\\evil.example/file.pdf' }, children: [] }],
    // Unknown / raw HTML style blocks and props.
    [{ type: 'rawHtml', props: {}, content: text('<script>alert(1)</script>'), children: [] }],
    [{ type: 'paragraph', props: { onclick: 'alert(1)' }, content: text('x'), children: [] }],
    [{ type: 'paragraph', props: {}, content: text('x'), children: [], html: '<b>x</b>' }],
    // Nested unsafe link in a child block and in a table cell.
    [
      {
        type: 'toggleListItem',
        content: text('More'),
        children: [
          {
            type: 'paragraph',
            content: [
              { type: 'link', href: 'data:text/html,hi', content: text('x') },
            ],
            children: [],
          },
        ],
      },
    ],
    [
      {
        type: 'table',
        content: {
          type: 'tableContent',
          rows: [
            {
              cells: [
                [
                  { type: 'link', href: 'javascript:alert(1)', content: text('x') },
                ],
              ],
            },
          ],
        },
        children: [],
      },
    ],
    // Shape violations the database validator must also reject.
    ['just a string'],
    [42],
    [{ type: 'paragraph', content: { type: 'text', text: 'x' }, children: [] }],
    [{ type: 'paragraph', content: [{ type: 'text', styles: {} }], children: [] }],
    [{ type: 'paragraph', content: [{ type: 'link', href: 'https://example.com', content: [{ type: 'link', href: 'https://example.com', content: text('x') }] }], children: [] }],
    [{ type: 'image', props: { url: 'https://example.com/x.png' }, content: text('x'), children: [] }],
    [{ type: 'heading', props: { level: 2, url: 'https://example.com' }, content: text('x'), children: [] }],
    [{ type: 'table', content: { type: 'tableContent', rows: ['nope'] }, children: [] }],
    [{ type: 'table', content: { type: 'tableContent', columnWidths: ['wide'], rows: [] }, children: [] }],
    [{ type: 'table', content: { type: 'tableContent', rows: [{ cells: [{ type: 'tableCell', props: { colspan: 0 }, content: text('x') }] }] }, children: [] }],
    [{ type: 'paragraph', content: text('x'), children: 'nope' }],
    // Invalid prop values.
    [{ type: 'heading', props: { level: 99 }, content: text('x'), children: [] }],
    [{ type: 'paragraph', props: { textColor: 'expression(alert(1))' }, content: text('x'), children: [] }],
    [],
    'not blocks',
  ];
  for (const blocks of cases) {
    assert.notEqual(validateBlogBlocks(blocks), null, JSON.stringify(blocks).slice(0, 120));
  }
});

test('block depth and count are capped', () => {
  let deep: Record<string, unknown> = {
    type: 'paragraph',
    content: text('leaf'),
    children: [],
  };
  for (let i = 0; i < 15; i += 1) {
    deep = { type: 'toggleListItem', content: text('level'), children: [deep] };
  }
  assert.match(validateBlogBlocks([deep]) ?? '', /nested too deeply/);

  const many = Array.from({ length: 2_001 }, () => ({
    type: 'paragraph',
    content: text('x'),
    children: [],
  }));
  assert.match(validateBlogBlocks(many) ?? '', /too many blocks/);
});
