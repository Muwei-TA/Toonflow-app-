import { z } from "zod";

const id = z.union([z.number().int(), z.string().min(1)]).transform(String);
const index = z.number().int().nonnegative();
const input = z.object({ name: z.string(), link: id.nullish(), widget: z.unknown().optional() });
const editorNode = z.object({
  id, type: z.string(), title: z.string().optional(), mode: z.number().optional(),
  inputs: z.array(input).default([]), widgets_values: z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]).nullish(),
});
const link = z.union([
  z.tuple([id, id, index, id, index]).rest(z.unknown()).transform(([key, from, slot]) => ({ key, from, slot })),
  z.object({ id, origin_id: id, origin_slot: index }).transform(row => ({ key: row.id, from: row.origin_id, slot: row.origin_slot })),
]);
const graph = z.object({ nodes: z.array(editorNode).max(5000), links: z.array(link).max(30000) });
const port = z.object({ name: z.string(), linkIds: z.array(id).nullish() });
const editor = graph.extend({ definitions: z.object({ subgraphs: z.array(graph.extend({
  id, inputs: z.array(port), outputs: z.array(port), inputNode: z.object({ id }), outputNode: z.object({ id }),
})).max(500) }).optional() });
const apiNode = z.object({ class_type: z.string(), inputs: z.record(z.string(), z.unknown()), _meta: z.object({ title: z.string().optional() }).optional() });
type Prompt = Record<string, z.infer<typeof apiNode>>;
type EditorNode = z.infer<typeof editorNode>;
type WidgetOptions = { default?: unknown; forceInput?: boolean; control_after_generate?: boolean; options?: Array<string | { key: string; inputs?: { required?: Record<string, WidgetSpec>; optional?: Record<string, WidgetSpec> } }> };
type WidgetSpec = [string | unknown[], WidgetOptions?];
export type NodeCatalog = Record<string, { input?: { required?: Record<string, WidgetSpec>; optional?: Record<string, WidgetSpec> }; output_node?: boolean }>;
export type MediaKind = "image" | "video" | "audio";

function outputType(name: string): MediaKind | undefined {
  if (/^(SaveImage|PreviewImage|SaveAnimatedWEBP|SaveAnimatedPNG)$/.test(name)) return "image";
  if (/^(SaveVideo|SaveWEBM|VHS_VideoCombine)$/.test(name)) return "video";
  if (/^(SaveAudio(?:MP3|Opus|Advanced)?|PreviewAudio)$/.test(name)) return "audio";
}

function widgetInputs(node: EditorNode, catalog: NodeCatalog) {
  const spec = catalog[node.type]?.input;
  if (!spec) throw new Error(`ComfyUI: ${node.type} — node unavailable`);
  const values = node.widgets_values ?? [];
  const inputs: Record<string, unknown> = Object.create(null);
  const fields = { ...spec.required, ...spec.optional };
  if (!Array.isArray(values)) {
    for (const name of Object.keys(fields)) if (Object.hasOwn(values, name)) inputs[name] = values[name];
    return inputs;
  }
  let offset = 0;
  function readWidgets(fields: Record<string, WidgetSpec>, prefix: string, values: unknown[]) {
    for (const [field, [type, options]] of Object.entries(fields)) {
      const name = prefix + field;
      const widget = Array.isArray(type) || type.split(",").every(kind => ["STRING", "INT", "FLOAT", "BOOLEAN", "COMBO", "COMFY_DYNAMICCOMBO_V3"].includes(kind));
      if (options?.forceInput || !widget) continue;
      const choices = options?.options;
      const first = choices?.[0];
      const fallback = options?.default ?? (Array.isArray(type) ? type[0] : typeof first === "object" ? first.key : first);
      const value = offset < values.length ? values[offset++] : fallback;
      if (value !== undefined) inputs[name] = value;
      if (options?.control_after_generate && ["fixed", "randomize", "increment", "decrement"].includes(String(values[offset]))) offset++;
      if (type === "COMFY_DYNAMICCOMBO_V3") {
        const choice = choices?.find(item => typeof item === "object" && item.key === value);
        if (typeof choice === "object") readWidgets({ ...choice.inputs?.required, ...choice.inputs?.optional }, name + ".", values);
      }
    }
  }
  readWidgets(fields, "", values);
  // 上传控件的附加值没有对应的执行输入；其他有额外控件的自定义节点需使用 API 格式。
  if (offset < values.length && !["LoadImage", "LoadImageMask", "LoadAudio"].includes(node.type)) {
    throw new Error(`ComfyUI: ${node.type} — export this workflow in API format`);
  }
  return inputs;
}

function editorPrompt(raw: unknown, catalog: NodeCatalog, issues: Map<string, string>): Prompt {
  const root = editor.parse(raw);
  const definitions = new Map(root.definitions?.subgraphs.map(def => [def.id, def]));
  const prompt: Prompt = Object.create(null);
  let count = 0;
  function expand(part: z.infer<typeof graph>, prefix: string, parents: Set<string>, external?: (slot: number) => unknown) {
    const links = new Map(part.links.map(item => [item.key, item]));
    const outputs = new Map<string, (slot: number) => unknown>();
    for (const node of part.nodes) {
      if (++count > 5000) throw new Error("ComfyUI workflow exceeds 5000 nodes");
      if (node.mode === 2 || ["Note", "MarkdownNote"].includes(node.type)) continue;
      const key = prefix + node.id;
      const getInput = (slot: number) => {
        const connection = node.inputs[slot]?.link;
        return connection == null ? undefined : resolveLink(connection);
      };
      if (node.type === "Reroute") { outputs.set(node.id, () => getInput(0)); continue; }
      if (node.type === "PrimitiveNode") { outputs.set(node.id, () => Array.isArray(node.widgets_values) ? node.widgets_values[0] : undefined); continue; }
      if (node.mode === 4) {
        // 同类型多输入的旁路必须由 ComfyUI 前端解析，避免连错端口。
        outputs.set(node.id, () => {
          if (node.inputs.length !== 1) throw new Error(`ComfyUI: ${node.type} — ambiguous bypass, export API format`);
          return getInput(0);
        });
        continue;
      }
      const sub = definitions.get(node.type);
      if (sub) {
        if (parents.has(sub.id)) throw new Error("ComfyUI: recursive subgraph");
        let child: ReturnType<typeof expand> | undefined;
        const childGraph = () => child ??= expand(sub, key + ":", new Set([...parents, sub.id]), slot => {
          const name = sub.inputs[slot]?.name;
          const ix = node.inputs.findIndex(item => item.name === name);
          const linked = ix < 0 ? undefined : getInput(ix);
          if (linked !== undefined) return linked;
          if (!Array.isArray(node.widgets_values)) return node.widgets_values?.[name ?? ""];
          // 部分提升控件保留在内部节点，空数组沿用节点原值。
          if (!node.widgets_values.length) return undefined;
          const widgetPorts = sub.inputs.filter(p => !node.inputs.some(i => i.name === p.name && !i.widget));
          return node.widgets_values[widgetPorts.findIndex(p => p.name === name)];
        });
        outputs.set(node.id, slot => {
          const source = sub.outputs[slot]?.linkIds?.[0];
          if (!source) throw new Error("ComfyUI: disconnected subgraph output");
          return childGraph().resolveLink(source);
        });
        // 子图可以自身包含输出节点。
        pending.push(() => childGraph());
        continue;
      }
      outputs.set(node.id, slot => [key, slot]);
      pending.push(() => {
        if (!Object.hasOwn(catalog, node.type)) return;
        try {
          const inputs = widgetInputs(node, catalog);
          for (const [i, item] of node.inputs.entries()) {
            if (item.link == null) continue;
            const value = getInput(i);
            if (value !== undefined) inputs[item.name] = value;
          }
          prompt[key] = { class_type: node.type, inputs, _meta: { title: node.title } };
        } catch (cause) {
          issues.set(key, cause instanceof Error ? cause.message : "Invalid ComfyUI node");
          prompt[key] = { class_type: node.type, inputs: {} };
        }
      });
    }
    function resolveLink(linkId: string): unknown {
      const value = links.get(linkId);
      if (!value) throw new Error("ComfyUI: broken workflow link");
      if (external && "inputNode" in part && value.from === (part.inputNode as { id: string }).id) return external(value.slot);
      const source = outputs.get(value.from);
      if (!source) throw new Error("ComfyUI: unsupported or muted link source");
      return source(value.slot);
    }
    return { resolveLink };
  }
  const pending: Array<() => unknown> = [];
  expand(root, "", new Set());
  for (const populate of pending) populate();
  return prompt;
}

export function compileWorkflow(raw: unknown, catalog: NodeCatalog) {
  const isEditor = raw && typeof raw === "object" && "nodes" in raw && Array.isArray(raw.nodes);
  const data = raw && typeof raw === "object" && "prompt" in raw ? raw.prompt : raw;
  const issues = new Map<string, string>();
  const prompt = isEditor ? editorPrompt(raw, catalog, issues) : z.record(z.string(), apiNode).parse(data);
  const outputs = new Map<MediaKind, string[]>();
  for (const [id, node] of Object.entries(prompt)) {
    const type = outputType(node.class_type);
    if (!type || !catalog[node.class_type]) continue;
    const ids = outputs.get(type) ?? [];
    ids.push(id);
    outputs.set(type, ids);
  }
  if (!outputs.size) throw new Error("ComfyUI: no supported image, video or audio output");
  return { prompt, outputs, issues };
}

export function workflowBranch(prompt: Prompt, outputs: string[], issues: Map<string, string>) {
  const result: Prompt = Object.create(null);
  function visit(id: string) {
    if (Object.hasOwn(result, id)) return;
    const issue = issues.get(id);
    if (issue) throw new Error(issue);
    if (!Object.hasOwn(prompt, id)) throw new Error(`ComfyUI: linked node ${id} unavailable`);
    const node = prompt[id]!;
    result[id] = structuredClone(node);
    for (const value of Object.values(node.inputs)) if (Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && Number.isInteger(value[1])) visit(value[0]);
  }
  outputs.forEach(visit);
  return result;
}

export function applyWorkflowPrompt(prompt: Prompt, text: string) {
  const negative = new Set<string>();
  const positive = new Set<string>();
  function upstream(value: unknown, seen: Set<string>, side: "positive" | "negative") {
    if (!Array.isArray(value) || typeof value[0] !== "string" || seen.has(value[0])) return;
    const node = prompt[value[0]];
    if (!node || (side === "negative" && node.class_type === "ConditioningZeroOut")) return;
    seen.add(value[0]);
    for (const [name, child] of Object.entries(node.inputs)) {
      if (name !== (side === "positive" ? "negative" : "positive")) upstream(child, seen, side);
    }
  }
  const promptSources = new Set<string>();
  for (const node of Object.values(prompt)) {
    upstream(node.inputs.positive, positive, "positive");
    upstream(node.inputs.negative, negative, "negative");
    for (const name of ["prompt", "positive_prompt", "text"]) {
      const ref = node.inputs[name];
      if (Array.isArray(ref) && typeof ref[0] === "string") promptSources.add(ref[0]);
    }
  }
  for (const [id, node] of Object.entries(prompt)) {
    const title = node._meta?.title ?? "";
    if (/negative|system[ _-]*prompt|负面|反向|系统提示/i.test(title) || (negative.has(id) && !positive.has(id))) continue;
    for (const field of ["text", "prompt", "positive_prompt", "value"]) {
      const current = node.inputs[field];
      if (typeof current !== "string") continue;
      if (current.includes("{{prompt}}")) node.inputs[field] = current.replaceAll("{{prompt}}", () => text);
      else if ((field === "text" && node.class_type.startsWith("CLIPTextEncode")) || field === "prompt" || field === "positive_prompt"
        || (field === "value" && /^PrimitiveString/.test(node.class_type) && (promptSources.has(id) || /prompt|提示词/i.test(title)))) node.inputs[field] = text;
    }
  }
}
