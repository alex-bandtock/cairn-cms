import { describe, expect, it } from 'vitest';
import { renderRichTextToHtml } from '../src/richtext.js';
import type { RichTextDocument, RichTextNode } from '../src/types.js';

describe('renderRichTextToHtml', () => {
  it('returns empty string for null, undefined, or invalid root documents', () => {
    expect(renderRichTextToHtml(null)).toBe('');
    expect(renderRichTextToHtml(undefined)).toBe('');
    expect(renderRichTextToHtml({ type: 'paragraph' } as unknown as RichTextDocument)).toBe('');
    expect(renderRichTextToHtml({ type: 'doc' })).toBe('');
  });

  it('renders all allowlisted TipTap nodes and marks cleanly', () => {
    const doc: RichTextDocument = {
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 2 },
          content: [{ type: 'text', text: 'Forth Community Pantry & Friends' }],
        },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Welcome ', marks: [{ type: 'bold' }] },
            { type: 'text', text: 'to ', marks: [{ type: 'italic' }] },
            { type: 'text', text: 'Leith', marks: [{ type: 'underline' }] },
            { type: 'text', text: ' old ', marks: [{ type: 'strike' }] },
            { type: 'text', text: 'SC049812', marks: [{ type: 'code' }] },
            { type: 'hardBreak' },
            {
              type: 'text',
              text: 'Visit site',
              marks: [
                {
                  type: 'link',
                  attrs: { href: 'https://forthpantry.org.uk', target: '_blank' },
                },
              ],
            },
          ],
        },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Fresh veg' }] }],
            },
          ],
        },
        {
          type: 'orderedList',
          attrs: { start: 3 },
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Step three' }] }],
            },
          ],
        },
        {
          type: 'blockquote',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Warmth & dignity' }] }],
        },
        {
          type: 'codeBlock',
          attrs: { language: 'ts' },
          content: [{ type: 'text', text: 'const x = 1 < 2 && 3 > 1;' }],
        },
        { type: 'horizontalRule' },
        {
          type: 'image',
          attrs: {
            src: '/api/media/forth-community-pantry/123',
            alt: 'Fresh "Scottish" veg & bread',
            title: "Pantry's display",
            width: 800,
            height: 600,
          },
        },
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableHeader',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Day' }] }],
                },
              ],
            },
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableCell',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Tuesday' }] }],
                },
              ],
            },
          ],
        },
      ],
    };

    const html = renderRichTextToHtml(doc, {
      headingLevelOffset: 1,
      imageBaseUrl: 'https://cms.example.org',
      imageTransform: { width: 640, format: 'webp' },
    });

    expect(html).toContain('<h3>Forth Community Pantry &amp; Friends</h3>');
    expect(html).toContain('<strong>Welcome </strong>');
    expect(html).toContain('<em>to </em>');
    expect(html).toContain('<u>Leith</u>');
    expect(html).toContain('<s> old </s>');
    expect(html).toContain('<code>SC049812</code>');
    expect(html).toContain('<br>');
    expect(html).toContain(
      '<a href="https://forthpantry.org.uk" target="_blank" rel="noopener noreferrer">Visit site</a>',
    );
    expect(html).toContain('<ul><li><p>Fresh veg</p></li></ul>');
    expect(html).toContain('<ol start="3"><li><p>Step three</p></li></ol>');
    expect(html).toContain('<blockquote><p>Warmth &amp; dignity</p></blockquote>');
    expect(html).toContain('<pre><code class="language-ts">const x = 1 &lt; 2 &amp;&amp; 3 &gt; 1;</code></pre>');
    expect(html).toContain('<hr>');
    expect(html).toContain(
      '<img src="https://cms.example.org/api/media/forth-community-pantry/123?w=640&amp;fm=webp" alt="Fresh &quot;Scottish&quot; veg &amp; bread" title="Pantry&#39;s display" width="800" height="600">',
    );
    expect(html).toContain('<table><tr><th><p>Day</p></th></tr><tr><td><p>Tuesday</p></td></tr></table>');
  });

  it('clamps heading levels to 1..6 and supports mailto, tel, and relative links', () => {
    const doc: RichTextDocument = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 5 }, content: [{ type: 'text', text: 'Deep' }] },
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Top' }] },
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'Email',
              marks: [{ type: 'link', attrs: { href: 'mailto:hello@forthpantry.org.uk' } }],
            },
            {
              type: 'text',
              text: 'Call',
              marks: [{ type: 'link', attrs: { href: 'tel:+441315550194' } }],
            },
            {
              type: 'text',
              text: 'About',
              marks: [{ type: 'link', attrs: { href: '/about#policies' } }],
            },
          ],
        },
      ],
    };

    const html = renderRichTextToHtml(doc, { headingLevelOffset: 3 });
    expect(html).toContain('<h6>Deep</h6>');
    expect(html).toContain('<h4>Top</h4>');
    expect(html).toContain('<a href="mailto:hello@forthpantry.org.uk">Email</a>');
    expect(html).toContain('<a href="tel:+441315550194">Call</a>');
    expect(html).toContain('<a href="/about#policies">About</a>');
  });

  it('enforces rel="noopener noreferrer" on target="_blank" even with custom linkRel', () => {
    const doc: RichTextDocument = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'External',
              marks: [{ type: 'link', attrs: { href: 'https://oscr.org.uk', target: '_blank' } }],
            },
          ],
        },
      ],
    };
    const html = renderRichTextToHtml(doc, { linkRel: 'nofollow' });
    expect(html).toBe(
      '<p><a href="https://oscr.org.uk" target="_blank" rel="nofollow noopener noreferrer">External</a></p>',
    );
  });

  it('escapes HTML entities in text nodes and drops unknown/malicious nodes and marks', () => {
    const doc: RichTextDocument = {
      type: 'doc',
      content: [
        {
          type: 'script',
          content: [{ type: 'text', text: 'alert(1)' }],
        },
        {
          type: 'iframe',
          attrs: { src: 'https://evil.example' },
        },
        {
          type: 'rawHtml',
          attrs: { html: '<img src=x onerror=alert(1)>' },
        },
        {
          type: 'paragraph',
          attrs: { onclick: 'alert(1)', style: 'background:url(javascript:alert(1))' },
          content: [
            {
              type: 'text',
              text: '<script>alert("xss")</script> & \'quoted\'',
              marks: [{ type: 'onclick', attrs: { handler: 'alert(1)' } }],
            },
          ],
        },
      ],
    };

    const html = renderRichTextToHtml(doc);
    expect(html).toBe('<p>&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; &#39;quoted&#39;</p>');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('onclick');
  });

  it('blocks every dangerous URL scheme, control-char obfuscation, and protocol-relative bypass', () => {
    const maliciousUrls = [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      '  javascript:alert(1)',
      'java\tscript:alert(1)',
      'java\nscript:alert(1)',
      'java\rscript:alert(1)',
      '\u0000javascript:alert(1)',
      '\u001fjavascript:alert(1)',
      '\u007fjavascript:alert(1)',
      'vbscript:msgbox(1)',
      'data:text/html,<script>alert(1)</script>',
      'data:image/svg+xml,<svg onload=alert(1)>',
      'file:///etc/passwd',
      'blob:https://example.com/uuid',
      'ftp://evil.example/file',
      '//evil.example/phish',
      '/\\evil.example/phish',
      '\\/evil.example/phish',
      '\\\\evil.example/phish',
      '\\evil.example/phish',
      'javascript&colon;alert(1)',
      'javascript&#58;alert(1)',
      'javascript&#x3a;alert(1)',
    ];

    for (const badUrl of maliciousUrls) {
      const linkDoc: RichTextDocument = {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'Click',
                marks: [{ type: 'link', attrs: { href: badUrl, target: '_blank' } }],
              },
            ],
          },
        ],
      };
      // Unsafe link omits <a> tag completely while preserving escaped inner text
      expect(renderRichTextToHtml(linkDoc), `link should block: ${JSON.stringify(badUrl)}`).toBe(
        '<p>Click</p>',
      );

      const imgDoc: RichTextDocument = {
        type: 'doc',
        content: [{ type: 'image', attrs: { src: badUrl, alt: 'bad' } }],
      };
      // Unsafe image omits <img> completely
      expect(renderRichTextToHtml(imgDoc), `image should block: ${JSON.stringify(badUrl)}`).toBe(
        '',
      );
    }

    // Images must also reject mailto:, tel:, and #fragment
    for (const nonImgUrl of ['mailto:a@b.com', 'tel:+441234', '#anchor', '?query=1']) {
      const imgDoc: RichTextDocument = {
        type: 'doc',
        content: [{ type: 'image', attrs: { src: nonImgUrl, alt: 'nope' } }],
      };
      expect(renderRichTextToHtml(imgDoc)).toBe('');
    }
  });

  it('rejects unsafe codeBlock language values and guards deep recursion (>32 levels)', () => {
    const codeDoc: RichTextDocument = {
      type: 'doc',
      content: [
        {
          type: 'codeBlock',
          attrs: { language: 'ts" onmouseover="alert(1)' },
          content: [{ type: 'text', text: 'safe' }],
        },
      ],
    };
    expect(renderRichTextToHtml(codeDoc)).toBe('<pre><code>safe</code></pre>');

    // Build 45-level nested blockquote tree
    let current: RichTextNode = {
      type: 'paragraph',
      content: [{ type: 'text', text: 'Too deep' }],
    };
    for (let i = 0; i < 45; i++) {
      current = { type: 'blockquote', content: [current] };
    }
    const deepDoc: RichTextDocument = { type: 'doc', content: [current] };
    const html = renderRichTextToHtml(deepDoc);
    expect(html).not.toContain('Too deep');
    expect(html.startsWith('<blockquote>')).toBe(true);
  });

  it('does not emit nested anchor tags when a text node has duplicate link marks', () => {
    const doc: RichTextDocument = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'Double link',
              marks: [
                { type: 'link', attrs: { href: 'https://first.example.org' } },
                { type: 'link', attrs: { href: 'https://second.example.org' } },
              ],
            },
            {
              type: 'text',
              text: 'Bad then good',
              marks: [
                { type: 'link', attrs: { href: 'javascript:alert(1)' } },
                { type: 'link', attrs: { href: 'https://safe.example.org' } },
                { type: 'link', attrs: { href: 'https://ignored.example.org' } },
              ],
            },
          ],
        },
      ],
    };

    expect(renderRichTextToHtml(doc)).toBe(
      '<p><a href="https://first.example.org">Double link</a><a href="https://safe.example.org">Bad then good</a></p>',
    );
  });
});
