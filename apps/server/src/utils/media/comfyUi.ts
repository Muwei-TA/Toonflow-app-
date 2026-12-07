import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import type { ProviderTaskData } from "@toonflow/providers";
import type { MediaGenerationRequest, MediaModel, MediaReference } from "@toonflow/tools-scaffold/runtime";
import conf from "@/utils/conf";
import { requireDirectModelAccess } from "@/utils/multiTenant/gateway";
import { applyWorkflowPrompt, compileWorkflow, workflowBranch, type MediaKind, type NodeCatalog } from "./comfyGraph";

const baseUrl = z.string().trim().max(2048).url().refine(value => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
}, "请输入有效的 HTTP 或 HTTPS 服务地址");
export const connectionSchema = z.strictObject({
  url: baseUrl, user: z.string().trim().max(200).regex(/^[^\r\n]*$/).optional(), apiKey: z.string().trim().max(4096).regex(/^[^\r\n]*$/).optional(),
});
type Connection = z.infer<typeof connectionSchema>;
type Workflow = ReturnType<typeof compileWorkflow>;
type Entry = { path: string; label: string; models: MediaModel[]; workflow?: Workflow; error?: string };
const listedFiles = z.array(z.object({ path: z.string().min(1), modified: z.number(), size: z.number().nonnegative() }));
const checkpoint = z.object({ job: z.string().uuid(), outputs: z.array(z.string()).min(1), provider: z.string(), model: z.string(), type: z.enum(["image", "video", "audio"]) });
const maxAssetBytes = 100 * 1024 * 1024;

function identity(connection: Connection) {
  // 绑定端点和用户目录，切换后不能把旧画布或任务派到其他后端。
  return "comfyUi" + createHash("sha256").update(connection.url.replace(/\/+$/, "") + "\0" + (connection.user ?? "")).digest("hex").slice(0, 24);
}

export function connectedProvider() {
  const result = connectionSchema.safeParse(conf.get("settings", {}).comfyUi);
  return result.success ? { connection: result.data, id: identity(result.data) } : undefined;
}

async function request(connection: Connection, path: string, init: RequestInit = {}, timeout = 15000) {
  requireDirectModelAccess();
  const deadline = AbortSignal.timeout(timeout);
  const headers = new Headers(init.headers);
  if (connection.apiKey) headers.set("Authorization", "Bearer " + connection.apiKey);
  if (connection.user) headers.set("Comfy-User", connection.user);
  return fetch(connection.url.replace(/\/+$/, "") + "/" + path, {
    ...init, headers, redirect: "error", signal: init.signal ? AbortSignal.any([init.signal, deadline]) : deadline,
  });
}

async function bytes(response: Response, limit: number) {
  if (!response.ok || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw new Error(response.ok ? "ComfyUI response exceeds size limit" : `ComfyUI HTTP ${response.status}`);
  }
  if (!response.body) throw new Error("ComfyUI returned an empty response");
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error("ComfyUI response exceeds size limit");
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  return Buffer.concat(chunks, size);
}

async function json(response: Response, limit = 4 * 1024 * 1024): Promise<unknown> {
  return JSON.parse((await bytes(response, limit)).toString("utf8"));
}

let cache: { key: string; expires: number; value: Promise<Entry[]> } | undefined;
let lastDiscovery: { key: string; manifest: string; expires: number; entries: Entry[] } | undefined;
async function discover(connection: Connection, key: string, fresh: boolean) {
  const signal = AbortSignal.timeout(90000);
  const fileResponse = await request(connection, "userdata?dir=workflows&recurse=true&full_info=true", { signal });
  const missing = fileResponse.status === 404;
  if (missing) await fileResponse.body?.cancel();
  const files = missing ? [] : listedFiles.parse(await json(fileResponse)).filter(file => /\.json$/i.test(file.path));
  const manifest = JSON.stringify(files);
  if (!fresh && lastDiscovery?.key === key && lastDiscovery.manifest === manifest && lastDiscovery.expires > Date.now()) return lastDiscovery.entries;
  const catalog = await json(await request(connection, "object_info", { signal }), 32 * 1024 * 1024) as NodeCatalog;
  if (!catalog?.SaveImage?.input) throw new Error("ComfyUI node catalog unavailable");
  if (files.length > 1000 || files.reduce((total, file) => total + file.size, 0) > 64 * 1024 * 1024) throw new Error("ComfyUI workflow catalog exceeds size limit");
  const entries: Entry[] = [];
  async function read(file: typeof files[number]): Promise<Entry> {
    const label = file.path.replace(/\.json$/i, "");
    const entry: Entry = { label, path: file.path, models: [] };
    try {
      if (file.path.split("/").some(segment => !segment || segment === "." || segment === ".." || /[\\\x00-\x1f]/.test(segment))) throw new Error("Invalid ComfyUI workflow path");
      const response = await request(connection, "userdata/" + encodeURIComponent("workflows/" + file.path), { signal });
      const workflow = compileWorkflow(await json(response), catalog);
      const issues: string[] = [];
      const valid = new Map<MediaKind, string[]>();
      const saved = (id: string) => !workflow.prompt[id]!.class_type.startsWith("Preview");
      const savedInputs = new Set<string>();
      const links = (node: Workflow["prompt"][string]) => Object.values(node.inputs)
        .filter(value => Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && Number.isInteger(value[1]))
        .map(value => JSON.stringify(value));
      for (const [type, outputs] of workflow.outputs) {
        const ids = outputs.filter(id => {
          try {
            const branch = workflowBranch(workflow.prompt, [id], workflow.issues);
            const unavailable = Object.values(branch).find(node => !Object.hasOwn(catalog, node.class_type));
            if (unavailable) throw new Error(`ComfyUI: ${unavailable.class_type} unavailable`);
            if (saved(id)) for (const node of Object.values(branch)) for (const link of links(node)) savedInputs.add(link);
            return true;
          } catch (cause) {
            issues.push(`${type} #${id}: ${cause instanceof Error ? cause.message : "Invalid branch"}`);
            return false;
          }
        });
        if (ids.length) valid.set(type, ids);
      }

      workflow.outputs.clear();
      for (const [type, ids] of valid) {
        const outputs = ids.some(saved) ? ids.filter(saved) : ids.filter(id =>
          !links(workflow.prompt[id]!).some(link => savedInputs.has(link)));
        if (!outputs.length) continue;
        workflow.outputs.set(type, outputs);
        const branch = workflowBranch(workflow.prompt, outputs, workflow.issues);
        const imageInputs = Object.values(branch).filter(node => node.class_type === "LoadImage").length;
        const mode = imageInputs === 0 ? ["text"] : type === "image" ? [imageInputs === 1 ? "singleImage" : "multiReference"]
          : imageInputs === 1 ? ["singleImage"] : [[`imageReference:${imageInputs}`]];
        const modelId = createHash("sha256").update(file.path + "\0" + type).digest("hex");
        entry.models.push({ providerId: identity(connection), providerLabel: "ComfyUI", modelId, label, type, mode });
      }
      if (issues.length) entry.error = issues.join("; ");
      entry.workflow = workflow;
    } catch (error) {
      entry.models = [];
      entry.error = error instanceof z.ZodError ? `Invalid ComfyUI workflow: ${error.issues[0]?.message}`
        : error instanceof Error ? error.message.split("\n")[0] : "Invalid workflow";
    }
    return entry;
  }
  for (let start = 0; start < files.length; start += 6) entries.push(...await Promise.all(files.slice(start, start + 6).map(read)));
  entries.sort((a, b) => a.path.localeCompare(b.path));
  if (cache?.key === key) lastDiscovery = { key, manifest, expires: Date.now() + 120000, entries };
  return entries;
}

function catalog(connection: Connection, fresh = false) {
  const key = JSON.stringify(connection);
  if (!fresh && cache?.key === key && cache.expires > Date.now()) return cache.value;
  const value = discover(connection, key, fresh);
  cache = { key, expires: Infinity, value };
  value.then(() => { if (cache?.value === value) cache.expires = Date.now() + 15000; },
    () => { if (cache?.value === value) cache = undefined; });
  return value;
}

export async function inspect(connection: Connection) {
  return (await catalog(connection, true)).map(({ path, models, error }) => ({ path, types: models.map(row => row.type), error }));
}

export async function listModels() {
  const active = connectedProvider();
  if (!active) return [];
  // 一个离线后端不能阻塞其他供应商；设置页连接检查仍显示实际错误。
  const timer = new AbortController();
  try {
    const entries = await Promise.race([catalog(active.connection).catch(() => []),
      wait(6000, [], { signal: timer.signal })]);
    return entries.flatMap(row => row.models);
  } finally { timer.abort(); }
}

type ReadImage = (item: MediaReference) => Promise<{ name?: string; mimeType: string; data: string }>;
export async function generate(type: MediaKind, input: MediaGenerationRequest, readImage: ReadImage, signal?: AbortSignal,
  saved?: ProviderTaskData, save?: (data: ProviderTaskData) => Promise<void>): Promise<MediaAsset[]> {
  const active = connectedProvider();
  if (!active || active.id !== input.providerId) throw new Error("ComfyUI connection changed");
  const { connection } = active;
  let task = saved ? checkpoint.parse(saved) : undefined;
  if (!task) {
    const entry = (await catalog(connection)).find(row => row.models.some(model => model.modelId === input.modelId && model.type === type));
    const workflow = entry?.workflow;
    const outputs = workflow?.outputs.get(type);
    if (!workflow || !outputs) throw new Error("ComfyUI workflow unavailable");
    const prompt = workflowBranch(workflow.prompt, outputs, workflow.issues);
    applyWorkflowPrompt(prompt, input.prompt);
    const images = [...(input.images ?? []), ...[input.firstFrame, input.lastFrame].filter((x): x is MediaReference => !!x)];
    const loaders = Object.values(prompt).filter(node => node.class_type === "LoadImage");
    if (images.length > loaders.length || input.videos?.length || input.audios?.length) throw new Error("ComfyUI workflow cannot accept the supplied references");
    for (const [i, ref] of images.entries()) {
      const image = await readImage(ref);
      const form = new FormData();
      const ext = image.mimeType.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "png";
      form.set("image", new Blob([Uint8Array.from(Buffer.from(image.data, "base64"))], { type: image.mimeType }), crypto.randomUUID() + "." + ext);
      const file = z.object({ name: z.string(), subfolder: z.string().optional() }).parse(await json(await request(connection, "upload/image", { method: "POST", body: form, signal })));
      loaders[i]!.inputs.image = [file.subfolder, file.name].filter(Boolean).join("/");
    }
    const response = await request(connection, "prompt", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompt }), signal });
    if (!response.ok) {
      const detail = z.object({ error: z.object({ message: z.string() }) }).safeParse(await json(new Response(response.body, { headers: response.headers }), 64 * 1024).catch(() => null));
      throw new Error(`ComfyUI HTTP ${response.status}: ${(detail.success ? detail.data.error.message : "workflow rejected").slice(0, 250)}`);
    }
    const { prompt_id: job } = z.object({ prompt_id: z.uuid() }).parse(await json(response));
    task = { job, outputs, type, provider: active.id, model: input.modelId };
    await save?.(task);
  }
  if (task.type !== type || task.provider !== active.id || task.model !== input.modelId) throw new Error("ComfyUI task does not match this workflow");
  const until = AbortSignal.timeout(60 * 60 * 1000);
  const running = signal ? AbortSignal.any([signal, until]) : until;
  for (;;) {
    const history = await json(await request(connection, "history/" + task.job, { signal: running })) as Record<string, {
      status?: { status_str?: string; completed?: boolean }; outputs?: Record<string, Record<string, unknown>>;
    }>;
    const item = history[task.job];
    if (item?.status?.status_str === "error") throw Object.assign(new Error("ComfyUI workflow execution failed"), { code: "MEDIA_TASK_FAILED" });
    if (item?.status?.completed || (item?.outputs && !item.status)) {
      const assets: MediaAsset[] = [];
      for (const id of task.outputs) {
        const output = item.outputs?.[id];
        for (const key of type === "audio" ? ["audio"] : type === "video" ? ["videos", "gifs", "images"] : ["images"]) {
          const files = output?.[key];
          if (!Array.isArray(files)) continue;
          for (const f of files) {
            if (typeof f?.filename !== "string" || !["temp", "output"].includes(f.type)) continue;
            const query = new URLSearchParams({ filename: f.filename, type: f.type, subfolder: f.subfolder ?? "" });
            const response = await request(connection, "view?" + query, { signal: running }, 120000);
            assets.push({ type: "binary", mediaType: type, mimeType: response.headers.get("content-type") ?? "", data: await bytes(response, maxAssetBytes) });
          }
        }
      }
      if (!assets.length) throw new Error("ComfyUI returned no media for the workflow output");
      return assets;
    }
    await wait(1000, undefined, { signal: running });
  }
}
