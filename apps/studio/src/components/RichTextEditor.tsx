import React, { useEffect, useId, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import Image from '@tiptap/extension-image';
import type { RichTextDocument } from '@cairn-cms/shared';
import { isSafeRichTextUri } from '../lib/format';
import type { AssetDTO } from '../lib/types';
import { MediaPickerDialog } from './MediaPickerDialog';
import { ModalDialog } from './ModalDialog';

const CairnImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      assetId: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-asset-id'),
        renderHTML: (attrs) => (attrs.assetId ? { 'data-asset-id': String(attrs.assetId) } : {}),
      },
      width: {
        default: null,
        parseHTML: (el) => {
          const w = el.getAttribute('width');
          return w ? Number(w) : null;
        },
        renderHTML: (attrs) => (attrs.width ? { width: String(attrs.width) } : {}),
      },
      height: {
        default: null,
        parseHTML: (el) => {
          const h = el.getAttribute('height');
          return h ? Number(h) : null;
        },
        renderHTML: (attrs) => (attrs.height ? { height: String(attrs.height) } : {}),
      },
      isDecorative: {
        default: false,
        parseHTML: (el) => el.getAttribute('data-decorative') === 'true',
        renderHTML: (attrs) => (attrs.isDecorative ? { 'data-decorative': 'true' } : {}),
      },
    };
  },
});

const EMPTY_DOC: RichTextDocument = {
  type: 'doc',
  content: [{ type: 'paragraph' }],
};

const RICH_TEXT_IMAGE_MIMES: readonly string[] = ['image/*'];

export interface RichTextEditorProps {
  id: string;
  value: RichTextDocument | null | undefined;
  onChange: (doc: RichTextDocument) => void;
  spaceSlug: string;
  activeLocale: string;
  defaultLocale: string;
  placeholder?: string;
  allowedNodes?: readonly string[];
  disabled?: boolean;
  invalid?: boolean;
  canUploadAssets?: boolean;
  ariaLabelledBy?: string;
  ariaDescribedBy?: string;
  onAssetInserted?: (asset: AssetDTO) => void;
}

export function RichTextEditor({
  id,
  value,
  onChange,
  spaceSlug,
  activeLocale,
  defaultLocale,
  placeholder = 'Write your charity story…',
  allowedNodes,
  disabled = false,
  invalid = false,
  canUploadAssets = false,
  ariaLabelledBy,
  ariaDescribedBy,
  onAssetInserted,
}: RichTextEditorProps) {
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const [mediaDialogOpen, setMediaDialogOpen] = useState(false);
  const lastEmittedRef = useRef<string>('');
  const linkInputId = useId();

  const allows = (nodeName: string): boolean => {
    if (!allowedNodes || allowedNodes.length === 0) return true;
    return allowedNodes.includes(nodeName);
  };

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3, 4] },
      }),
      Link.configure({
        openOnClick: false,
        autolink: false,
        HTMLAttributes: {
          rel: 'noopener noreferrer',
        },
      }),
      Placeholder.configure({
        placeholder,
      }),
      CairnImage.configure({
        inline: false,
        allowBase64: false,
      }),
    ],
    content: value && value.type === 'doc' ? value : EMPTY_DOC,
    editable: !disabled,
    editorProps: {
      attributes: {
        id,
        role: 'textbox',
        'aria-multiline': 'true',
        ...(ariaLabelledBy ? { 'aria-labelledby': ariaLabelledBy } : {}),
        ...(ariaDescribedBy ? { 'aria-describedby': ariaDescribedBy } : {}),
      },
    },
    onUpdate: ({ editor: instance }) => {
      const json = instance.getJSON() as RichTextDocument;
      lastEmittedRef.current = JSON.stringify(json);
      onChange(json);
    },
  });

  useEffect(() => {
    if (!editor) return;
    if (editor.isEditable !== !disabled) {
      editor.setEditable(!disabled, false);
    }
  }, [editor, disabled]);

  useEffect(() => {
    if (!editor) return;
    const incoming = value && value.type === 'doc' ? value : EMPTY_DOC;
    const serialized = JSON.stringify(incoming);
    if (serialized === lastEmittedRef.current) return;
    const currentSerialized = JSON.stringify(editor.getJSON());
    if (serialized !== currentSerialized) {
      lastEmittedRef.current = serialized;
      editor.commands.setContent(incoming, false);
    }
  }, [editor, value]);

  const openLinkDialog = () => {
    if (!editor) return;
    const existing = editor.getAttributes('link').href;
    setLinkUrl(typeof existing === 'string' ? existing : '');
    setLinkError(null);
    setLinkDialogOpen(true);
  };

  const applyLink = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editor) return;
    const trimmed = linkUrl.trim();
    if (!trimmed) {
      editor.chain().focus().unsetLink().run();
      setLinkDialogOpen(false);
      return;
    }
    if (!isSafeRichTextUri(trimmed, true)) {
      setLinkError(
        'Enter a valid http(s), mailto:, tel:, or relative (/, #, ?) URL. Scripts and data URLs are blocked.',
      );
      return;
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href: trimmed }).run();
    setLinkDialogOpen(false);
  };

  const handleInsertImage = (assets: AssetDTO[]) => {
    const asset = assets[0];
    if (!editor || !asset) return;
    onAssetInserted?.(asset);
    const resolvedAlt = asset.isDecorative
      ? ''
      : asset.altText[activeLocale]?.trim() || asset.altText[defaultLocale]?.trim() || '';

    editor
      .chain()
      .focus()
      .insertContent({
        type: 'image',
        attrs: {
          src: asset.url,
          alt: resolvedAlt,
          title: asset.title ?? undefined,
          width: asset.width ?? undefined,
          height: asset.height ?? undefined,
          assetId: asset.id,
          isDecorative: asset.isDecorative,
        },
      })
      .run();
  };

  return (
    <div
      className={`rt-shell${invalid ? ' rt-shell--invalid' : ''}${disabled ? ' rt-shell--disabled' : ''}`}
    >
      <div className="rt-toolbar" role="toolbar" aria-label="Rich text formatting">
        <button
          type="button"
          className="rt-btn"
          disabled={disabled || !editor}
          aria-pressed={editor?.isActive('bold') ?? false}
          onClick={() => editor?.chain().focus().toggleBold().run()}
          title="Bold"
        >
          <strong>B</strong>
        </button>
        <button
          type="button"
          className="rt-btn"
          disabled={disabled || !editor}
          aria-pressed={editor?.isActive('italic') ?? false}
          onClick={() => editor?.chain().focus().toggleItalic().run()}
          title="Italic"
        >
          <em>I</em>
        </button>
        <button
          type="button"
          className="rt-btn"
          disabled={disabled || !editor}
          aria-pressed={editor?.isActive('strike') ?? false}
          onClick={() => editor?.chain().focus().toggleStrike().run()}
          title="Strikethrough"
        >
          <s>S</s>
        </button>
        <button
          type="button"
          className="rt-btn"
          disabled={disabled || !editor}
          aria-pressed={editor?.isActive('code') ?? false}
          onClick={() => editor?.chain().focus().toggleCode().run()}
          title="Inline code"
        >
          <code>&lt;/&gt;</code>
        </button>

        {allows('heading') ? (
          <>
            <span className="rt-toolbar-sep" aria-hidden="true" />
            <button
              type="button"
              className="rt-btn"
              disabled={disabled || !editor}
              aria-pressed={editor?.isActive('heading', { level: 2 }) ?? false}
              onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
            >
              H2
            </button>
            <button
              type="button"
              className="rt-btn"
              disabled={disabled || !editor}
              aria-pressed={editor?.isActive('heading', { level: 3 }) ?? false}
              onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
            >
              H3
            </button>
            <button
              type="button"
              className="rt-btn"
              disabled={disabled || !editor}
              aria-pressed={editor?.isActive('heading', { level: 4 }) ?? false}
              onClick={() => editor?.chain().focus().toggleHeading({ level: 4 }).run()}
            >
              H4
            </button>
          </>
        ) : null}

        <span className="rt-toolbar-sep" aria-hidden="true" />

        {allows('bulletList') ? (
          <button
            type="button"
            className="rt-btn"
            disabled={disabled || !editor}
            aria-pressed={editor?.isActive('bulletList') ?? false}
            onClick={() => editor?.chain().focus().toggleBulletList().run()}
          >
            Bullets
          </button>
        ) : null}
        {allows('orderedList') ? (
          <button
            type="button"
            className="rt-btn"
            disabled={disabled || !editor}
            aria-pressed={editor?.isActive('orderedList') ?? false}
            onClick={() => editor?.chain().focus().toggleOrderedList().run()}
          >
            Numbered
          </button>
        ) : null}
        {allows('blockquote') ? (
          <button
            type="button"
            className="rt-btn"
            disabled={disabled || !editor}
            aria-pressed={editor?.isActive('blockquote') ?? false}
            onClick={() => editor?.chain().focus().toggleBlockquote().run()}
          >
            Quote
          </button>
        ) : null}
        {allows('horizontalRule') ? (
          <button
            type="button"
            className="rt-btn"
            disabled={disabled || !editor}
            onClick={() => editor?.chain().focus().setHorizontalRule().run()}
          >
            Rule
          </button>
        ) : null}

        <span className="rt-toolbar-sep" aria-hidden="true" />

        <button
          type="button"
          className="rt-btn"
          disabled={disabled || !editor}
          aria-pressed={editor?.isActive('link') ?? false}
          onClick={openLinkDialog}
        >
          Link
        </button>

        {allows('image') ? (
          <button
            type="button"
            className="rt-btn"
            disabled={disabled || !editor}
            onClick={() => setMediaDialogOpen(true)}
          >
            Image
          </button>
        ) : null}

        <span className="rt-toolbar-sep" aria-hidden="true" />

        <button
          type="button"
          className="rt-btn"
          disabled={disabled || !editor?.can().undo()}
          onClick={() => editor?.chain().focus().undo().run()}
        >
          Undo
        </button>
        <button
          type="button"
          className="rt-btn"
          disabled={disabled || !editor?.can().redo()}
          onClick={() => editor?.chain().focus().redo().run()}
        >
          Redo
        </button>
      </div>

      <div className="rt-content">
        <EditorContent editor={editor} />
      </div>

      <ModalDialog
        open={linkDialogOpen}
        onClose={() => setLinkDialogOpen(false)}
        title="Insert or Edit Link"
        description="Leave blank to remove an existing link."
        size="sm"
      >
        <form onSubmit={applyLink} className="stack">
          <div className="field">
            <label htmlFor={linkInputId} className="field-label">
              Destination URL
            </label>
            <p className="field-hint">
              Use https://, http://, mailto:, tel:, or a relative path such as /events.
            </p>
            <input
              id={linkInputId}
              type="text"
              className="field-control"
              value={linkUrl}
              onChange={(e) => {
                setLinkUrl(e.target.value);
                setLinkError(null);
              }}
              placeholder="https://forthpantry.org.uk"
              aria-invalid={linkError ? 'true' : 'false'}
              autoFocus
            />
            {linkError ? <p className="field-error">{linkError}</p> : null}
          </div>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setLinkDialogOpen(false)}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-primary">
              Save Link
            </button>
          </div>
        </form>
      </ModalDialog>

      <MediaPickerDialog
        open={mediaDialogOpen}
        onClose={() => setMediaDialogOpen(false)}
        spaceSlug={spaceSlug}
        defaultLocale={defaultLocale}
        allowedMimeTypes={RICH_TEXT_IMAGE_MIMES}
        canUpload={canUploadAssets}
        onSelect={handleInsertImage}
      />
    </div>
  );
}
