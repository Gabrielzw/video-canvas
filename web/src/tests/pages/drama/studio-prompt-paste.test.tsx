import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import type { Editor } from "@tiptap/core";

import type { Segment } from "@/api/drama/type";
import type { Studio } from "@/pages/drama/studio/use-studio";
import { installDom, type DomEnv } from "@/tests/helpers/dom";
import { docToPrompt } from "@/utils/canvas/prompt-tokens";
import type { RefAsset } from "@/utils/drama/segment-assets";
import { planSegmentInput } from "@/utils/drama/segment-input";

let dom: DomEnv;
let PromptPane: typeof import("@/pages/drama/studio/prompt-pane").PromptPane;
let StudioContext: typeof import("@/pages/drama/studio/use-studio").StudioContext;
const mounted: (() => Promise<void>)[] = [];

beforeAll(async () => {
  dom = await installDom();
  // jsdom has no layout for the editor's scroll-to-caret after paste.
  Object.assign(dom.win.Range.prototype, {
    getClientRects: () => [],
    getBoundingClientRect: () => new dom.win.DOMRect(),
  });
  ({ PromptPane } = await import("@/pages/drama/studio/prompt-pane"));
  ({ StudioContext } = await import("@/pages/drama/studio/use-studio"));
});

afterEach(async () => {
  for (const unmount of mounted.splice(0)) await unmount();
});
afterAll(() => dom.restore());

const INITIAL = "开头 @[门](door) #[运镜](motion/old) 替换 结尾";
const STATION_REF = "@[废弃车站](station)";
const H3 = { prompt: INITIAL, sourceHash: "original", edited: false, updatedAt: "" };
const segment: Segment = {
  id: "s1",
  episodeNo: 1,
  seq: 0,
  seconds: 10,
  prompt: INITIAL,
  takes: [],
  chosenTaskId: "",
  status: "idle",
  revision: 1,
  updatedAt: "",
  adaptations: { h3: H3 },
};

const station: RefAsset = {
  id: "station",
  type: "scene",
  name: "车站",
  look: "",
  label: "废弃车站",
  aliases: ["站台"],
  episodes: [1],
  kind: "image",
  src: "https://cdn.test/station.png",
  assetId: "42",
  generating: false,
};
const door: RefAsset = {
  ...station,
  id: "door",
  name: "门",
  label: "门",
  aliases: [],
  src: null,
  assetId: undefined,
};
const assets = [station, door];

async function mountDraft(initial: Segment, promptView: Studio["promptView"]) {
  let handle: Parameters<Studio["registerEditor"]>[0] | undefined;
  const patch = mock<Studio["actions"]["patch"]>(async (_id, input) => {
    const { prompt, adaptation } = input;
    const adaptations = adaptation
      ? { ...initial.adaptations, h3: { ...H3, prompt: adaptation.prompt, edited: true } }
      : initial.adaptations;
    return { ...initial, prompt: prompt ?? initial.prompt, adaptations, revision: 2 };
  });
  const context = {
    assets,
    assetsStatus: "ready",
    no: 1,
    plan: null,
    format: "h3",
    promptView,
    setPromptView: () => {},
    adaptStateOf: () => "fresh",
    adaptErrors: {},
    actions: { patch },
    reportSave: () => {},
    setDraft: mock(() => {}),
    registerEditor: (editor: NonNullable<typeof handle>) => {
      handle = editor;
      return () => {
        handle = undefined;
      };
    },
  } satisfies Partial<Omit<Studio, "actions">> & { actions: Pick<Studio["actions"], "patch"> };
  const { container, unmount } = await dom.mount(
    <StudioContext.Provider value={context as Studio}>
      <PromptPane segment={initial} />
    </StudioContext.Provider>,
  );
  const textbox = container.querySelector<HTMLElement & { editor: Editor }>("[role=textbox]")!;
  expect(textbox).not.toBeNull();
  const editor = textbox.editor;
  mounted.push(async () => {
    await unmount();
    editor.destroy();
  });
  return { textbox, editor, patch, flush: () => handle!.flush() };
}

function paste(textbox: HTMLElement, clipboard: Record<string, string>) {
  return dom.act(async () => {
    const event = new dom.win.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { getData: (type: string) => clipboard[type] ?? "" },
    });
    textbox.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
}

function selectText(editor: Editor, text: string) {
  let from = -1;
  editor.state.doc.descendants((node, pos) => {
    const offset = node.text?.indexOf(text) ?? -1;
    if (offset >= 0) from = pos + offset;
  });
  expect(from).toBeGreaterThan(0);
  editor.commands.setTextSelection({ from, to: from + text.length });
}

describe("片场提示词粘贴", () => {
  test("多行纯文本只替换选区，保留空行和已有标签，一次撤销恢复原文", async () => {
    const { editor, textbox } = await mountDraft(segment, "source");
    await dom.act(async () => {
      selectText(editor, "替换");
      editor.commands.insertContent("保留替换");
      selectText(editor, "替换");
    });
    const beforePaste = INITIAL.replace("替换", "保留替换");
    await paste(textbox, { "text/plain": "@站台， \r\n\r\n下一行" });
    expect(docToPrompt(editor.getJSON())).toBe(
      beforePaste.replace("替换", `${STATION_REF}， \n\n下一行`),
    );
    expect(textbox.querySelector('[data-ref="station"]')?.textContent).toContain("废弃车站");
    expect(textbox.querySelector('[data-ref="door"]')).not.toBeNull();
    expect(textbox.querySelector('[data-preset="motion/old"]')).not.toBeNull();
    await dom.act(async () => {
      expect(editor.commands.undo()).toBe(true);
    });
    expect(docToPrompt(editor.getJSON())).toBe(beforePaste);
  });

  test("粘贴编辑器复制的内容，保留素材和预设节点，再匹配尚未绑定的名称", async () => {
    const { editor, textbox } = await mountDraft(
      { ...segment, prompt: `${INITIAL} @站台` },
      "source",
    );
    await dom.act(async () => {
      editor.commands.selectAll();
    });
    const { dom: copied, text } = editor.view.serializeForClipboard(
      editor.state.selection.content(),
    );
    await paste(textbox, { "text/plain": text, "text/html": copied.innerHTML });
    expect(docToPrompt(editor.getJSON())).toBe(`${INITIAL} ${STATION_REF}`);
  });

  for (const view of ["source", "adapted"] as const) {
    test(`${view} 保存引用节点 ID，重挂后仍显示标签并作为生成参考图`, async () => {
      const { textbox, patch, flush } = await mountDraft(segment, view);
      await dom.act(async () => {
        textbox.editor.commands.selectAll();
      });
      await paste(textbox, { "text/plain": "参考@车站，慢慢推近。" });
      const prompt = `参考${STATION_REF}，慢慢推近。`;
      await dom.act(flush);
      const input = view === "source" ? { prompt } : { adaptation: { format: "h3", prompt } };
      expect(patch).toHaveBeenCalledWith(segment.id, input);
      const saved = await patch.mock.results[0].value;
      const reopened = await mountDraft(saved, view);
      expect(reopened.textbox.querySelector('[data-ref="station"]')).not.toBeNull();
      const plan = planSegmentInput({
        prompt: docToPrompt(reopened.editor.getJSON()),
        assets,
        caps: { ops: ["omni"], refs: { image: { on: true, max: 9, max_mb: 10 } } },
        seconds: saved.seconds,
        ratio: "9:16",
        overrides: {},
      });
      expect(plan.refs.map((ref) => ref.id)).toEqual(["station"]);
      expect(plan.input.images).toEqual([42]);
    });
  }
});
