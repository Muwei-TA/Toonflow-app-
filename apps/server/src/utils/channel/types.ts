export type RequestOptions = { signal?: AbortSignal };
export type AuthenticatedOptions = RequestOptions & { token: string };

export type Captcha = { svg: string; captcha: string };
export type UserInfo = { userName: string; phone: string };
export type Login = { token: string; info: UserInfo };
export type LoginParams = { userName: string; password: string; captcha: string; originalCaptcha: string };

export type PluginType = "node" | "tool" | "skill" | "agent" | "ext";
export type PluginIdentity = { type: PluginType; identifier: string };
export type PluginExistence = PluginIdentity & { exists: boolean };
export type Plugin = {
  id: number;
  identifier: string;
  type: PluginType;
  name: string;
  state: 0 | 1 | 2;
  version?: string;
  supplier?: string;
  desc?: string;
  link?: string;
  fileName?: string;
  isCollected?: boolean;
  rejectReason?: string;
  tags?: { text: string; color: string }[];
  demoVideoUrl?: string;
  coverUrl?: string;
};
export type PluginsParams = { page: number; limit: number; type: PluginType | "all" | "my" | "collection"; searchKeyword?: string };
export type UploadPluginParams = { name: string; identifier: string; type: PluginType; desc?: string; fileBase64: string; fileName: string; version: string; demoVideoKey?: string; coverKey?: string };
export type UpdatePluginParams = { id: number; name: string; desc?: string; fileBase64: string; fileName: string; version: string; demoVideoKey?: string; coverKey?: string };
export type PluginUploadSignatureParams = { kind: "video" | "cover"; fileName: string };
export type PluginUploadSignature = { uploadUrl: string; fileKey: string; contentType: string };

export interface Channel {
  getCaptcha(options?: RequestOptions): Promise<Captcha>;
  login(params: LoginParams, options?: RequestOptions): Promise<Login>;
  getPlugins(params: PluginsParams, options: AuthenticatedOptions): Promise<{ list: Plugin[]; total: number }>;
  getPluginExistence(plugins: PluginIdentity[], options: AuthenticatedOptions): Promise<PluginExistence[]>;
  toggleCollection(pluginId: number, options: AuthenticatedOptions): Promise<{ collected: boolean }>;
  getPluginUploadSignature(params: PluginUploadSignatureParams, options: AuthenticatedOptions): Promise<PluginUploadSignature>;
  uploadPlugin(params: UploadPluginParams, options: AuthenticatedOptions): Promise<string>;
  updatePlugin(params: UpdatePluginParams, options: AuthenticatedOptions): Promise<string>;
  deletePlugin(id: number, options: AuthenticatedOptions): Promise<string>;
}
