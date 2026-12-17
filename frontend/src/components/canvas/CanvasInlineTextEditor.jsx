/** 卡片内富文本编辑：沿用预览排版，不随节点回传重置输入。 */
import { useCallback, useEffect, useRef } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import { createCanvasTextEditorExtensions } from './CanvasTextEditorExtensions';

export default function CanvasInlineTextEditor({ initialContent, onContentChange, onFinish }) {
  const containerRef = useRef(null);
  const callbacksRef = useRef({ onContentChange, onFinish });
  const lastContentRef = useRef(initialContent);
  const dirtyRef = useRef(false);
  const composingRef = useRef(false);
  const finishedRef = useRef(false);
  useEffect(() => { callbacksRef.current = { onContentChange, onFinish }; });

  const commit = useCallback((currentEditor) => {
    if (!dirtyRef.current || currentEditor.isDestroyed) return;
    const content = currentEditor.storage.markdown.getMarkdown();
    if (content !== lastContentRef.current) {
      lastContentRef.current = content;
      callbacksRef.current.onContentChange(content);
    }
  }, []);
  const finish = useCallback((currentEditor) => {
    if (finishedRef.current) return;
    commit(currentEditor);
    finishedRef.current = true;
    callbacksRef.current.onFinish();
  }, [commit]);
  const editor = useEditor({
    extensions: createCanvasTextEditorExtensions(),
    content: initialContent,
    parseOptions: { preserveWhitespace: 'full' },
    immediatelyRender: false,
    autofocus: 'end',
    editorProps: { attributes: { role: 'textbox', 'aria-label': '文本节点正文', 'aria-multiline': 'true' } },
    onUpdate: ({ editor: currentEditor }) => {
      dirtyRef.current = true;
      if (!composingRef.current && !currentEditor.view.composing) commit(currentEditor);
    },
    onBlur: ({ editor: currentEditor }) => {
      // 失焦可能早于组词结束，避免把未确认的拼音写入结果。
      if (!composingRef.current) finish(currentEditor);
    },
  });

  useEffect(() => {
    if (!editor) return;
    const outside = (event) => {
      // commands.blur() 会等到下一帧，直接失焦才能在下游点击前提交正文。
      if (!editor.isDestroyed && !containerRef.current?.contains(event.target)) editor.view.dom.blur();
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [editor]);

  return <div ref={containerRef} className="canvas-node__inline-editor canvas-node__rich-text nodrag nowheel nopan"
    onKeyDown={(event) => event.stopPropagation()} onKeyUp={(event) => event.stopPropagation()}
    onCompositionStart={() => { composingRef.current = true; }}
    onCompositionEnd={() => {
      if (!editor || editor.isDestroyed || finishedRef.current) return;
      // ProseMirror 可能还未将最终汉字写入文档。保持组词保护，先同步 DOM，再读取 Markdown。
      editor.view.domObserver.flush();
      composingRef.current = false;
      if (editor.isFocused) commit(editor);
      else finish(editor);
    }}>
    <EditorContent editor={editor} />
  </div>;
}
