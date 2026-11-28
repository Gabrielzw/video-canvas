import { closeHistory } from "@tiptap/pm/history";
import { Fragment, Slice, type Node, type Schema } from "@tiptap/pm/model";
import type { EditorProps } from "@tiptap/pm/view";

import { promptToDoc, promptToInline } from "./prompt-tokens";

type ResolveText = (text: string) => string;

function hasEditorSlice(document: Document, html: string): boolean {
  if (!html.includes("data-pm-slice")) return false;
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content.querySelector("[data-pm-slice]") !== null;
}

function resolveFragment(content: Fragment, schema: Schema, resolve: ResolveText): Fragment {
  const nodes: Node[] = [];
  content.forEach((node) => {
    if (node.text === undefined) {
      nodes.push(node.isLeaf ? node : node.copy(resolveFragment(node.content, schema, resolve)));
      return;
    }
    const text = resolve(node.text);
    if (text === node.text) nodes.push(node);
    else nodes.push(...promptToInline(text).map((part) => schema.nodeFromJSON(part)));
  });
  return Fragment.fromArray(nodes);
}

/** 外部文本按原始换行粘贴；编辑器复制的切片保留现有的引用、预设和段落。 */
export function promptPasteHandler(resolve: ResolveText): NonNullable<EditorProps["handlePaste"]> {
  return (view, event, slice) => {
    const clipboard = event.clipboardData;
    const text = clipboard?.getData("text/plain");
    const html = clipboard?.getData("text/html") ?? "";
    const { schema, tr } = view.state;
    const pasted =
      text && !hasEditorSlice(view.dom.ownerDocument, html)
        ? Slice.maxOpen(
            schema.nodeFromJSON(promptToDoc(resolve(text.replace(/\r\n?/g, "\n")))).content,
          )
        : new Slice(
            resolveFragment(slice.content, schema, resolve),
            slice.openStart,
            slice.openEnd,
          );
    if (!pasted.size) return false;
    view.dispatch(
      closeHistory(tr.replaceSelection(pasted))
        .setMeta("paste", true)
        .setMeta("uiEvent", "paste")
        .scrollIntoView(),
    );
    return true;
  };
}
