import { describe, expect, test } from "bun:test";

import type { CanvasGraphDto } from "@/api/canvas/type";
import { createPastedRefMatcher } from "@/utils/drama/prompt-paste";
import { assetsFromGraph, type RefAsset } from "@/utils/drama/segment-assets";

const role = (id: string, look: string, episodes: RefAsset["episodes"]): RefAsset => ({
  id,
  name: "林川",
  look,
  label: `林川 · ${look}`,
  type: "character",
  kind: "character",
  src: null,
  generating: false,
  episodes,
  aliases: ["小川", "林川"],
});

const casual = role("casual", "便装", [1]);
const uniform = role("uniform", "制服", [2]);

describe("片场粘贴素材引用", () => {
  test("只转换有右边界的显式 @，保留原标点、空格、换行和编号", () => {
    const numbered = {
      ...casual,
      id: "number",
      name: "图片1",
      label: "图片1",
      look: "",
      aliases: [],
    };
    const match = createPastedRefMatcher([casual, numbered], 1);
    const text = "林川走进车站\n@林川走进车站；参考@林川， @林川 走进车站\n\n@图片1";
    expect(match(text)).toBe(
      "林川走进车站\n@林川走进车站；参考@[林川 · 便装](casual)， @[林川 · 便装](casual) 走进车站\n\n@图片1",
    );
    expect(createPastedRefMatcher([casual], 1)("@林川")).toBe("@[林川 · 便装](casual)");
  });

  test("完整造型优先，匹配最长名称且不从未知造型降成简称", () => {
    const match = createPastedRefMatcher([casual, uniform], 1);
    expect(match("@林川·制服，@林川 · 便装；@林川 · 雨衣；@林川 · 制服少年")).toBe(
      "@[林川 · 制服](uniform)，@[林川 · 便装](casual)；@林川 · 雨衣；@林川 · 制服少年",
    );
    expect(match("@小川 · 制服")).toBe("@[林川 · 制服](uniform)");
  });

  test("本集和全集资产优先，没有本集候选时只选唯一节点", () => {
    expect(createPastedRefMatcher([uniform, casual], 1)("@小川")).toBe("@[林川 · 便装](casual)");
    expect(createPastedRefMatcher([uniform], 1)("@林川")).toBe("@[林川 · 制服](uniform)");
    expect(createPastedRefMatcher([uniform, casual], 3)("@林川")).toBe("@林川");
    expect(createPastedRefMatcher([uniform, { ...casual, episodes: [] }], 1)("@林川")).toBe(
      "@[林川 · 便装](casual)",
    );
  });

  test("本集仍有冲突时不替换，也不退回匹配更短的名称", () => {
    const duplicate = { ...uniform, id: "other-uniform", episodes: [1] };
    const match = createPastedRefMatcher([casual, duplicate, { ...uniform, episodes: [1] }], 1);
    expect(match("@林川；@林川 · 制服；@林川 · 便装")).toBe(
      "@林川；@林川 · 制服；@[林川 · 便装](casual)",
    );
  });

  test("使用图谱里已有的标题、名称和别名，同时保留原有引用与预设", () => {
    const nodes: CanvasGraphDto["nodes"] = [
      {
        id: "station",
        type: "canvas",
        position: { x: 0, y: 0 },
        data: {
          kind: "image",
          label: "废弃车站",
          drama: { type: "scene", name: "车站", episodes: [1], aliases: ["站台", "", 7] },
        },
      },
    ];
    const match = createPastedRefMatcher(assetsFromGraph(nodes), 1);
    const text = "@[@站台](old) #[运镜 @站台](motion/old) @站台、@废弃车站；@车站";
    expect(match(text)).toBe(
      "@[@站台](old) #[运镜 @站台](motion/old) @[废弃车站](station)、@[废弃车站](station)；@[废弃车站](station)",
    );
  });

  test("支持名称内部的空格与标点，不把邮件和更长的未登记单词当引用", () => {
    const audio = { ...casual, name: "Studio (A)", label: "Studio (A)", look: "", aliases: [] };
    const scene = { ...audio, id: "station", name: "Station", label: "Station" };
    const match = createPastedRefMatcher([audio, scene], 1);
    expect(match("@studio (A)，crew@Station.com @Stationery @Station")).toBe(
      "@[Studio (A)](casual)，crew@Station.com @Stationery @[Station](station)",
    );
  });
});
