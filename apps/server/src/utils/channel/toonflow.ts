import { z } from "zod";
import { t, translateMessage } from "@/lib/i18n";
import type {
  AuthenticatedOptions, Captcha, Channel, Login, LoginParams, Plugin, PluginExistence, PluginIdentity,
  PluginsParams, PluginType, PluginUploadSignature, PluginUploadSignatureParams, RequestOptions,
  UpdatePluginParams, UploadPluginParams,
} from "./types";

const pluginTypes: PluginType[] = ["node", "tool", "skill", "agent", "ext"];
const tagColor = z.string().regex(/^(?:|#[\da-f]{3}|#[\da-f]{6}|#[\da-f]{8})$/i);

function fail(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

function requireText(value: unknown, message: string) {
  if (typeof value !== "string" || !value.trim()) fail(message);
}

function authenticated(options: AuthenticatedOptions) {
  if (!options.token?.trim()) fail("请先在插件市场完成官方市场认证", 401);
  return { token: options.token.trim(), signal: options.signal };
}

function isMediaUrl(value: unknown, allowEmpty = false): value is string {
  if (allowEmpty && value === "") return true;
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const url = new URL(value);
  return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password;
}

export class Toonflow implements Channel {
  private async request<T>(params: {
    path: string; method: "GET" | "POST"; data?: unknown; token?: string; signal?: AbortSignal; timeout?: number; sensitiveValues?: string[]; cache?: "no-store";
  }): Promise<T> {
    const timeout = AbortSignal.timeout(params.timeout ?? 20000);
    const signal = params.signal ? AbortSignal.any([params.signal, timeout]) : timeout;
    let response: Response | undefined;
    let body: { code?: unknown; data?: unknown; message?: unknown } | null;
    try {
      response = await fetch("https://api.toonflow.net" + params.path, {
        method: params.method,
        signal,
        redirect: "error",
        ...(params.cache ? { cache: params.cache } : {}),
        headers: {
          Accept: "application/json",
          ...(params.data !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(params.token ? { Authorization: "Bearer " + params.token } : {}),
        },
        ...(params.data !== undefined ? { body: JSON.stringify(params.data) } : {}),
      });
      body = await response.json() as typeof body;
    } catch {
      if (params.signal?.aborted) fail("请求已取消", 499);
      if (timeout.aborted) fail("插件市场请求超时，请重试", 504);
      if (response && !response.ok) fail(t`插件市场请求失败（HTTP ${response.status}）`, response.status >= 400 && response.status <= 599 ? response.status : 502);
      fail(response ? "插件市场响应格式不正确" : "插件市场请求失败，请检查网络连接", 502);
    }
    if (params.signal?.aborted) fail("请求已取消", 499);
    if (!response.ok || body?.code !== 200) {
      const status = !response.ok ? response.status : body?.code;
      let message = typeof body?.message === "string" && body.message.trim() ? body.message : "插件市场请求失败";
      const input = params.data as Record<string, unknown> | null | undefined;
      for (const secret of [...(params.sensitiveValues ?? []), params.token, input?.password, input?.captcha, input?.originalCaptcha]) {
        if (typeof secret === "string" && secret) message = message.replaceAll(secret, "••••••");
      }
      message = message.replace(/(Bearer\s+)[^\s"'<>]+/gi, "$1••••••").slice(0, 1000);
      fail(message, typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599 ? status : 502);
    }
    return body.data as T;
  }

  async getCaptcha(options?: RequestOptions): Promise<Captcha> {
    const data = await this.request<Captcha>({ method: "GET", path: "/web/toonflow/user/getCaptcha", signal: options?.signal });
    if (!data || typeof data.svg !== "string" || !data.svg.trim() || typeof data.captcha !== "string" || !data.captcha.trim()) {
      fail("图形验证码响应格式不正确", 502);
    }
    return { svg: data.svg, captcha: data.captcha };
  }

  async login(params: LoginParams, options?: RequestOptions): Promise<Login> {
    requireText(params.userName, "请输入手机号或邮箱");
    if (typeof params.password !== "string" || !params.password) fail("请输入密码");
    requireText(params.captcha, "请输入图形验证码");
    requireText(params.originalCaptcha, "请先获取图形验证码");
    const data = await this.request<Login>({
      method: "POST", path: "/web/toonflow/user/login", signal: options?.signal,
      data: {
        userName: params.userName.trim(), password: params.password,
        captcha: params.captcha.trim(), originalCaptcha: params.originalCaptcha,
      },
    });
    if (!data || typeof data.token !== "string" || !data.token.trim() || !data.info
      || typeof data.info.userName !== "string" || typeof data.info.phone !== "string") fail("登录响应格式不正确", 502);
    return { token: data.token, info: { userName: data.info.userName, phone: data.info.phone } };
  }

  async getPlugins(params: PluginsParams, options: AuthenticatedOptions): Promise<{ list: Plugin[]; total: number }> {
    if (!Number.isSafeInteger(params.page) || params.page < 1) fail("页码必须为正整数");
    if (!Number.isSafeInteger(params.limit) || params.limit < 1 || params.limit > 50) fail("每页数量必须为 1 至 50 的整数");
    if (![...pluginTypes, "all", "my", "collection"].includes(params.type)) fail("不支持的插件列表类型");
    if (params.searchKeyword !== undefined && typeof params.searchKeyword !== "string") fail("插件搜索关键词格式不正确");
    // ACT: 上游实际部署路径包含两层 web，不能按 URL 根路径合并去掉其中一层。
    const data = await this.request<{ list: Plugin[]; total: unknown }>({
      ...authenticated(options), method: "POST", path: "/web/web/plugIn/getPlugIn",
      data: {
        page: params.page, limit: params.limit, type: params.type,
        ...(params.searchKeyword !== undefined ? { searchKeyword: params.searchKeyword.trim() } : {}),
      },
    });
    const total = typeof data?.total === "string" && data.total.trim() ? Number(data.total) : data?.total;
    if (typeof total !== "number" || !Number.isSafeInteger(total) || total < 0 || !Array.isArray(data?.list) || data.list.length > params.limit
      || data.list.some(item => !item || !Number.isSafeInteger(item.id) || item.id < 1 || !pluginTypes.includes(item.type)
        || typeof item.identifier !== "string" || !item.identifier.trim() || typeof item.name !== "string" || ![0, 1, 2].includes(item.state)
        || (item.version !== undefined && typeof item.version !== "string")
        || [item.supplier, item.desc, item.link, item.fileName, item.rejectReason].some(value => value != null && typeof value !== "string")
        || [item.demoVideoUrl, item.coverUrl].some(value => value != null && !isMediaUrl(value, true))
        || (item.tags != null && !z.array(z.object({ text: z.string(), color: tagColor })).safeParse(item.tags).success)
        || (item.isCollected != null && typeof item.isCollected !== "boolean")
        || (item.state === 1 && (typeof item.link !== "string" || !item.link.trim()
          || typeof item.fileName !== "string" || !item.fileName.trim())))) fail("插件市场列表格式不正确", 502);
    return {
      total,
      list: data.list.map(item => ({
        id: item.id,
        identifier: item.identifier,
        type: item.type,
        name: item.name,
        state: item.state,
        version: item.version,
        supplier: item.supplier ?? undefined,
        desc: item.desc ?? undefined,
        link: item.link ?? undefined,
        fileName: item.fileName ?? undefined,
        isCollected: item.isCollected ?? false,
        rejectReason: item.rejectReason ?? undefined,
        tags: item.tags ?? [],
        demoVideoUrl: item.demoVideoUrl || undefined,
        coverUrl: item.coverUrl || undefined,
      })),
    };
  }

  getPluginExistence(plugins: PluginIdentity[], options: AuthenticatedOptions): Promise<PluginExistence[]> {
    if (!Array.isArray(plugins) || !plugins.length) fail("待检查插件不能为空");
    return this.request<PluginExistence[]>({
      ...authenticated(options), method: "POST", path: "/web/web/plugIn/getPluginExistence", data: { plugins },
    });
  }

  async toggleCollection(pluginId: number, options: AuthenticatedOptions): Promise<{ collected: boolean }> {
    if (!Number.isSafeInteger(pluginId) || pluginId < 1) fail("插件 ID 必须为正整数");
    const data = await this.request<{ collected: boolean }>({
      ...authenticated(options), method: "POST", path: "/web/web/plugIn/toggleCollection", data: { pluginId },
    });
    if (!data || typeof data.collected !== "boolean") fail("插件收藏响应格式不正确", 502);
    return { collected: data.collected };
  }

  async getPluginUploadSignature(params: PluginUploadSignatureParams, options: AuthenticatedOptions): Promise<PluginUploadSignature> {
    const data = await this.request<PluginUploadSignature>({
      ...authenticated(options), method: "POST", path: "/web/web/plugIn/getUploadSignature", data: params,
    });
    if (!data || !isMediaUrl(data.uploadUrl) || typeof data.fileKey !== "string" || !data.fileKey || data.fileKey.length > 512
      || !["video/mp4", "video/webm", "image/jpeg", "image/png", "image/webp"].includes(data.contentType)) {
      fail("插件素材上传签名格式不正确", 502);
    }
    return data;
  }

  async uploadPlugin(params: UploadPluginParams, options: AuthenticatedOptions): Promise<string> {
    for (const [value, label] of [[params.name, "插件名称"], [params.identifier, "插件标识"], [params.fileBase64, "插件文件内容"],
      [params.fileName, "插件文件名"], [params.version, "版本号"]] as const) {
      if (typeof value !== "string" || !value.trim()) fail(t`${translateMessage(label)}不能为空`);
    }
    if (!pluginTypes.includes(params.type)) fail("不支持的插件类型");
    if (params.desc !== undefined && typeof params.desc !== "string") fail("插件描述格式不正确");
    const extension = params.type === "skill" || params.type === "agent" ? ".zip" : ".js";
    if (!params.fileName.trim().toLowerCase().endsWith(extension)) fail(t`此类插件只支持 ${extension} 文件`);
    const data = await this.request<string>({
      ...authenticated(options), method: "POST", path: "/web/web/plugIn/uploadPlugin", timeout: 60000,
      data: {
        name: params.name.trim(), identifier: params.identifier.trim(), type: params.type,
        ...(params.desc !== undefined ? { desc: params.desc.trim() } : {}),
        fileBase64: `data:${extension === ".zip" ? "application/zip" : "text/javascript"};base64,${params.fileBase64}`,
        fileName: params.fileName.trim(), version: params.version.trim(),
        ...(params.demoVideoKey !== undefined ? { demoVideoKey: params.demoVideoKey } : {}),
        ...(params.coverKey !== undefined ? { coverKey: params.coverKey } : {}),
      },
    });
    if (typeof data !== "string") fail("上传插件响应格式不正确", 502);
    return data;
  }

  async updatePlugin(params: UpdatePluginParams, options: AuthenticatedOptions): Promise<string> {
    if (!Number.isSafeInteger(params.id) || params.id < 1) fail("插件 ID 必须为正整数");
    for (const [value, label] of [[params.name, "插件名称"], [params.fileBase64, "插件文件内容"],
      [params.fileName, "插件文件名"], [params.version, "版本号"]] as const) {
      if (typeof value !== "string" || !value.trim()) fail(t`${translateMessage(label)}不能为空`);
    }
    if (params.desc !== undefined && typeof params.desc !== "string") fail("插件描述格式不正确");
    const archive = params.fileName.trim().toLowerCase().endsWith(".zip");
    if (!archive && !params.fileName.trim().toLowerCase().endsWith(".js")) fail("插件文件只支持 .js 或 .zip 文件");
    const data = await this.request<string>({
      ...authenticated(options), method: "POST", path: "/web/web/plugIn/updatePlugin", timeout: 60000,
      data: {
        id: params.id, name: params.name.trim(), version: params.version.trim(),
        ...(params.desc !== undefined ? { desc: params.desc.trim() } : {}),
        fileBase64: `data:${archive ? "application/zip" : "text/javascript"};base64,${params.fileBase64}`,
        fileName: params.fileName.trim(),
        ...(params.demoVideoKey !== undefined ? { demoVideoKey: params.demoVideoKey } : {}),
        ...(params.coverKey !== undefined ? { coverKey: params.coverKey } : {}),
      },
    });
    if (typeof data !== "string") fail("重新提交插件响应格式不正确", 502);
    return data;
  }

  async deletePlugin(id: number, options: AuthenticatedOptions): Promise<string> {
    if (!Number.isSafeInteger(id) || id < 1) fail("插件 ID 必须为正整数");
    const data = await this.request<string>({
      ...authenticated(options), method: "POST", path: "/web/web/plugIn/deletePlugin", data: { id },
    });
    if (typeof data !== "string") fail("删除插件响应格式不正确", 502);
    return data;
  }
}
