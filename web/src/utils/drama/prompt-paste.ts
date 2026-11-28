import { formatPromptPreset, formatPromptRef, parsePrompt } from "@/utils/canvas/prompt-tokens";

import { inEpisode, type RefAsset } from "./segment-assets";

const SPACED_LOOK_SEPARATOR = /[\p{Zs}\t]*·[\p{Zs}\t]*/gu;
const NAME_END = String.raw`(?![\p{L}\p{N}\p{M}\p{Pc}]|\.[\p{L}\p{N}]|${SPACED_LOOK_SEPARATOR.source})`;
const NUMBERED_REF =
  /^(?:图片|视频|音频|image|video|audio)[\p{Zs}\t]*\p{Nd}+(?![\p{L}\p{N}\p{M}\p{Pc}])/iu;
const EMAIL_PREFIX = /[a-z0-9_]/i;

const nameKey = (name: string): string =>
  name
    .trim()
    .replace(SPACED_LOOK_SEPARATOR, "·")
    .replace(/[A-Z]/g, (letter) => letter.toLowerCase());

function namePattern(key: string): string {
  return key.replace(/[.*+?^${}()|[\]\\]|[a-z]|·/g, (char) => {
    if (char === "·") return SPACED_LOOK_SEPARATOR.source;
    if (/[a-z]/.test(char)) return `[${char}${char.toUpperCase()}]`;
    return `\\${char}`;
  });
}

function indexAssetNames(assets: readonly RefAsset[]): Map<string, Map<string, RefAsset>> {
  const names = new Map<string, Map<string, RefAsset>>();
  for (const asset of assets) {
    const base = [asset.name, ...(asset.aliases ?? [])];
    const looks = asset.look ? base.map((name) => `${name} · ${asset.look}`) : [];
    for (const label of [asset.label, ...base, ...looks]) {
      const key = nameKey(label);
      if (!key || /[\r\n]/.test(key)) continue;
      if (!names.has(key)) names.set(key, new Map());
      names.get(key)?.set(asset.id, asset);
    }
  }
  return names;
}

function uniqueRef(assets: readonly RefAsset[], episode: number): string | undefined {
  const here = assets.filter((asset) => inEpisode(asset, episode));
  const candidates = here.length > 0 ? here : assets;
  if (candidates.length !== 1) return undefined;
  const [asset] = candidates;
  return formatPromptRef(asset.id, asset.label);
}

/** 只改粘贴的显式 @；完整名称优先，同名时只采纳唯一候选。 */
export function createPastedRefMatcher(
  assets: readonly RefAsset[],
  episode: number,
): (text: string) => string {
  const index = indexAssetNames(assets);
  if (index.size === 0) return (text) => text;
  const refs = new Map(
    Array.from(index, ([key, candidates]) => [key, uniqueRef([...candidates.values()], episode)]),
  );
  // 有歧义的名称也放进表达式，避免退到更短的别名。
  const names = [...refs.keys()].sort((a, b) => b.length - a.length).map(namePattern);
  const ref = new RegExp(`@(${names.join("|")})${NAME_END}`, "gu");

  return (text) =>
    parsePrompt(text)
      .map((part) => {
        if (part.type === "ref") return formatPromptRef(part.id, part.label);
        if (part.type === "preset") return formatPromptPreset(part.kind, part.id, part.label);
        return part.text.replace(ref, (token: string, name: string, offset: number) => {
          if (offset > 0 && EMAIL_PREFIX.test(part.text[offset - 1])) return token;
          if (NUMBERED_REF.test(part.text.slice(offset + 1))) return token;
          return refs.get(nameKey(name)) ?? token;
        });
      })
      .join("");
}
