import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { useEffect } from "react";
import * as assetApi from "@/api/asset";

import type { AssetDto } from "@/api/asset/type";
import type { TaskView } from "@/api/generation-task/type";
import type { VoiceGeneration } from "@/hooks/use-voice-generation";
import { installDom, type DomEnv } from "@/tests/helpers/dom";
import type { CanvasNode } from "@/types";
import { planBackfill } from "@/utils/tasks/backfill";

const ROLE: CanvasNode = {
  id: "hero",
  type: "canvas",
  position: { x: 0, y: 0 },
  data: {
    kind: "character",
    label: "林晚",
    status: "done",
    taskId: "401",
    assetId: "10",
    src: "/files/cover-old.png",
    character: {
      name: "林晚",
      look: "日常",
      extras: [{ assetId: "11", src: "/files/extra.png" }],
      voice: {
        mode: "audio",
        assetId: "12",
        src: "/files/voice.mp3",
        origin: "library",
        name: "林晚",
      },
    },
  },
};
const NEW_COVER = { id: "20", url: "/files/cover-new.png", kind: "image" } as AssetDto;
const VOICE = {
  models: [],
  options: [],
  modelsStatus: "ready",
  task: { phase: "idle" },
} as unknown as VoiceGeneration;

let dom: DomEnv;
let mountRole: () => Promise<Awaited<ReturnType<DomEnv["mount"]>>>;
let mounted: Awaited<ReturnType<DomEnv["mount"]>> | undefined;
let current: CanvasNode["data"];
const restores: (() => void)[] = [];

beforeAll(async () => {
  dom = await installDom();
  const { ReactFlowProvider, useNodes, useStoreApi } = await import("@xyflow/react");
  const { CharacterDetailDialog } =
    await import("@/components/canvas-editor/character-detail-dialog");
  const { AssetCard } = await import("@/pages/drama/workspace/asset-card");
  const { toAssetItems } = await import("@/utils/drama/assets");
  function Body() {
    const [role] = useNodes<CanvasNode>();
    const store = useStoreApi<CanvasNode>();
    useEffect(() => {
      current = role.data;
      store.setState({ hasDefaultNodes: true });
    }, [role, store]);
    return (
      <>
        <AssetCard
          item={toAssetItems([role])[0]!}
          index={0}
          multi={false}
          selected={false}
          onToggle={() => {}}
          onLocate={() => {}}
          onEditPrompt={() => {}}
          onEditCharacter={() => {}}
        />
        <CharacterDetailDialog
          id={role.id}
          data={role.data}
          voiceGen={VOICE}
          open
          onOpenChange={() => {}}
        />
      </>
    );
  }
  mountRole = () =>
    dom.mount(
      <ReactFlowProvider initialNodes={[ROLE]}>
        <Body />
      </ReactFlowProvider>,
    );
});
afterAll(() => dom.restore());
afterEach(async () => {
  await mounted?.unmount();
  mounted?.container.remove();
  mounted = undefined;
  for (const restore of restores.splice(0)) restore();
});

const dialog = () => dom.win.document.body.querySelector('[role="dialog"]');
const preview = () =>
  dialog()?.querySelector('[aria-label="放大预览形象图"] img')?.getAttribute("src");
const action = (name: string) =>
  Array.from(dialog()?.querySelectorAll("button") ?? []).find(
    (b) => b.textContent?.trim() === name,
  );

function chooseFile() {
  const file = new File(["test image"], "cover.png", { type: "image/png" });
  const click = spyOn(dom.win.HTMLInputElement.prototype, "click").mockImplementation(function (
    this: HTMLInputElement,
  ) {
    expect(this.accept).toContain("image/*");
    Object.defineProperty(this, "files", { value: [file] });
    this.dispatchEvent(new dom.win.Event("change"));
  });
  restores.push(() => click.mockRestore());
  return file;
}

test("已有主图的角色可上传新图，完成后卡面更新，原图进入历史", async () => {
  const pending = Promise.withResolvers<AssetDto>();
  const upload = spyOn(assetApi, "uploadAsset").mockImplementation(() => pending.promise);
  restores.push(() => upload.mockRestore());
  const file = chooseFile();
  mounted = await mountRole();

  const replace = action("更换主图");
  expect(replace).toBeDefined();
  await dom.click(replace);
  expect(upload).toHaveBeenCalledWith(file);
  expect(preview()).toBe(ROLE.data.src);
  expect(action("上传中…")?.disabled).toBe(true);

  await dom.act(async () => pending.resolve(NEW_COVER));
  expect(preview()).toBe(NEW_COVER.url);
  expect(
    mounted.container.querySelector('[data-slot="asset-card"] img')?.getAttribute("src"),
  ).toContain(NEW_COVER.url);
  expect(current).toMatchObject({
    assetId: NEW_COVER.id,
    activeOutputId: NEW_COVER.id,
    character: ROLE.data.character,
  });
  expect(current.outputs?.map((output) => output.assetId)).toEqual([
    ROLE.data.assetId,
    NEW_COVER.id,
  ]);
  const oldTask = {
    id: 401,
    status: "succeeded",
    outputs: [{ url: ROLE.data.src, asset_id: 10, media_type: "image/png" }],
  } as TaskView;
  expect(planBackfill(current, oldTask)).toBeNull();
});

test("更换主图上传失败时保留旧图，入口恢复可用", async () => {
  const upload = spyOn(assetApi, "uploadAsset").mockRejectedValue(new Error("上传失败"));
  restores.push(() => upload.mockRestore());
  chooseFile();
  mounted = await mountRole();

  expect(action("更换主图")).toBeDefined();
  await dom.click(action("更换主图"));

  expect(upload).toHaveBeenCalledTimes(1);
  expect(preview()).toBe(ROLE.data.src);
  expect(current.assetId).toBe(ROLE.data.assetId);
  expect(action("更换主图")?.disabled).toBe(false);
});
