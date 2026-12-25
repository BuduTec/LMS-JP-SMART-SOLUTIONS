import assert from 'node:assert/strict';
import test from 'node:test';
// @ts-expect-error Node type stripping needs the explicit .ts extension.
import { isValidBlogUrl, previewSaveStatus, validateBlogBlocks } from './blog-admin.ts';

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
