import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { toast } from "sonner";
import { MemoryRouter } from "react-router";

import AssetsPage from "@/pages/assets";
import { installDom, type DomEnv } from "@/tests/helpers/dom";
import service from "@/utils/requests/service";

const FOLDER = { id: "1f", name: "参考图", item_count: 0, created_at: "2026-10-15" };
const IMG = () => new File(["image"], "参考图.png", { type: "image/png" });
const AUDIO = () => new File(["audio"], "声音.mp3", { type: "audio/mpeg" });
const LIBRARY = "/assets?tab=library";

let dom: DomEnv;
let mounted: Awaited<ReturnType<DomEnv["mount"]>>;
let requests: ReturnType<typeof stubAssetRequests>;

beforeAll(async () => {
  dom = await installDom();
});
afterAll(() => dom.restore());
beforeEach(() => {
  requests = stubAssetRequests();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted?.container.remove();
  for (const request of Object.values(requests)) request.mockRestore();
});

/** 只替换 HTTP 调用，保留资产页、文件校验、上传队列与登记逻辑。 */
function stubAssetRequests() {
  const assets = new Map<number, object>();
  const get = spyOn(service, "get").mockImplementation((async (url: string) => ({
    items: url === "/asset-folders" ? [FOLDER] : [],
  })) as typeof service.get);
  const upload = spyOn(service, "upload").mockImplementation((async (
    url: string,
    body: FormData,
  ) => {
    expect(url).toBe("/assets");
    const file = body.get("file") as File;
    const id = assets.size + 1;
    const asset = {
      id,
      file_name: file.name,
      mime_type: file.type,
      kind: file.type.split("/")[0],
      url: `/files/${id}`,
    };
    assets.set(id, asset);
    return asset;
  }) as typeof service.upload);
  const post = spyOn(service, "post").mockImplementation((async (url: string, body: unknown) => {
    if (url === "/assets/upload-intents") return { mode: "proxy" };
    expect(url).toBe("/asset-library/items");
    const { asset_id, folder_id } = body as { asset_id: number; folder_id: string | null };
    return { id: `item-${asset_id}`, asset: assets.get(asset_id), folder_id };
  }) as typeof service.post);
  return { get, upload, post, error: spyOn(toast, "error") };
}

async function openLibrary(path = LIBRARY) {
  mounted = await dom.mount(
    <MemoryRouter initialEntries={[path]}>
      <AssetsPage />
    </MemoryRouter>,
  );
  return mounted.container;
}

function transferEvent(type: "drop" | "dragenter" | "paste", files: readonly File[]) {
  const event = new dom.win.Event(type, { bubbles: true, cancelable: true });
  const items = files.map((file) => ({ kind: "file", type: file.type, getAsFile: () => file }));
  return Object.defineProperty(event, type === "paste" ? "clipboardData" : "dataTransfer", {
    value: { types: files.length > 0 ? ["Files"] : ["text/plain"], items, files },
  });
}

async function dispatch(target: EventTarget, event: Event) {
  await dom.act(async () => {
    target.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

const registeredFolders = () =>
  requests.post.mock.calls.flatMap(([url, body]) =>
    url === "/asset-library/items" ? [(body as { folder_id: string | null }).folder_id] : [],
  );

test("焦点在页面时，粘贴多个媒体文件直接登记到根目录", async () => {
  const container = await openLibrary();

  expect(await dispatch(dom.win.document.body, transferEvent("paste", [IMG(), AUDIO()]))).toBe(
    true,
  );

  expect(registeredFolders()).toEqual([null, null]);
  expect(container.textContent).toContain("参考图.png");
  expect(container.textContent).toContain("声音.mp3");
});

test("切进文件夹后，粘贴使用新目录并提示不支持的文件", async () => {
  const container = await openLibrary();
  await dom.click(container.querySelector('[aria-label="打开文件夹 参考图"]'));
  const unsupported = new File(["text"], "笔记.txt", { type: "text/plain" });

  await dispatch(dom.win.document.body, transferEvent("paste", [unsupported, IMG()]));

  expect(registeredFolders()).toEqual([FOLDER.id]);
  expect(requests.error).toHaveBeenCalledWith("不支持的文件类型：笔记.txt");
  expect(container.textContent).toContain("参考图.png");
});

test("文件拖入时显示目标文件夹，松开后自动上传", async () => {
  const container = await openLibrary(`${LIBRARY}&folder=${FOLDER.id}`);
  const target = container.querySelector('[data-slot="empty-mark"]')!;
  const files = [IMG()];

  await dispatch(target, transferEvent("dragenter", files));
  const hint = Array.from(container.querySelectorAll("span")).find(
    (span) => span.textContent === "松开上传到「参考图」",
  );
  expect(hint?.parentElement?.classList.contains("opacity-100")).toBe(true);
  expect(await dispatch(target, transferEvent("drop", files))).toBe(true);
  expect(registeredFolders()).toEqual([FOLDER.id]);
  expect(container.textContent).toContain("参考图.png");
});

test("搜索框和其他资产页签不接管粘贴，普通文字照常粘贴", async () => {
  const container = await openLibrary();
  const body = dom.win.document.body;
  const input = container.querySelector('[aria-label="搜索文件名"]')!;

  expect(await dispatch(input, transferEvent("paste", [IMG()]))).toBe(false);
  expect(await dispatch(input, transferEvent("paste", []))).toBe(false);
  const humans = Array.from(container.querySelectorAll('[role="tab"]')).find(
    (tab) => tab.textContent === "真人库",
  );
  await dom.click(humans);
  expect(await dispatch(body, transferEvent("paste", [IMG()]))).toBe(false);
  expect(requests.upload).not.toHaveBeenCalled();
});
