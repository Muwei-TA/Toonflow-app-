import { Database } from "bun:sqlite";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { dirname, posix, resolve } from "node:path";
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { lstat, mkdir, open } from "@toonflow/file";
import conf from "@/utils/conf";
import { assertAppRequest } from "@/utils/mcp/control";
import { isEnabled as isMultiTenantEnabled } from "@/utils/multiTenant/mode";
import { localIdentityContext, localSessionCookie } from "./context";
import { authenticateHost, canSetup } from "@/utils/multiTenant";

const internalAuthHeader = "x-toonflow-internal-auth";
const internalSecret = randomBytes(32).toString("hex");
const internalSecretDigest = createHash("sha256").update(internalSecret).digest();
const sessionTtlMs = 7 * 24 * 60 * 60 * 1000;
const maxFailedAttempts = 5;
const lockDurationMs = 60 * 1000;
const maxLockMultiplier = 8;

export const localAccountSchema = z.string().trim().transform(value => value.normalize("NFKC"))
  .pipe(z.string().min(1, "请输入账号名称").max(64, "账号名称不能超过 64 个字符").regex(/^[^\s\u0000-\u001f\u007f]+$/, "账号名称不能包含空白或控制字符"))
  .refine(value => value.toLowerCase().length <= 64, "账号名称过长");
export const localPasswordSchema = z.string().min(8, "密码至少需要 8 位字符").max(128, "密码不能超过 128 位字符");
export const localRoleSchema = z.enum(["admin", "user"]);
export const localUserIdSchema = z.uuid();

export type LocalAuthRole = z.infer<typeof localRoleSchema>;
export type LocalAuthUser = {
  id: string;
  userName: string;
  role: LocalAuthRole;
};
export type LocalManagedUser = LocalAuthUser & {
  disabled: boolean;
  createdAt: number;
  lastLoginAt: number;
};

type UserRow = {
  id: string;
  userName: string;
  userNameKey: string;
  role: LocalAuthRole;
  passwordHash: string;
  disabled: number;
  authVersion: number;
  failedAttempts: number;
  lockedUntil: number;
  createdAt: number;
  lastLoginAt: number;
};

type SessionRow = {
  tokenHash: string;
  userId: string;
  authVersion: number;
  expiresAt: number;
};

type UserSettingsRow = {
  userId: string;
  data: string;
  revision: number;
};

const publicApiRoutes = new Set([
  "GET:/api/auth/session",
  "POST:/api/auth/setup",
  "POST:/api/auth/login",
  "POST:/api/auth/register",
  "POST:/api/auth/logout",
  "GET:/api/multitenant/user/session",
  "POST:/api/multitenant/hostsession",
  "POST:/api/connection/disconnect",
  "POST:/api/desktop/ready",
  "POST:/api/mobilelink/pair",
  "GET:/api/mobilelink/heartbeat",
]);

const adminOnlyPrefixes = [
  "/api/assets/",
  "/api/channel/",
  "/api/providers/",
  "/api/plugins/",
  "/api/mcp/",
  "/api/mobilelink/",
  "/api/auth/users/",
];

const adminOnlyExactRoutes = new Set([
  "PUT:/api/auth/settings",
  "POST:/api/desktop/plugins/install",
  "POST:/api/ffmpeg/download",
  "POST:/api/ffmpeg/cancel",
  "POST:/api/desktop/update/check",
  "POST:/api/desktop/update/download",
  "POST:/api/desktop/update/apply",
  "POST:/api/localmodels/download",
  "POST:/api/localmodels/importfile",
  "POST:/api/nodes/install",
  "DELETE:/api/nodes/uninstall",
  "PUT:/api/nodes/setenabled",
  "PUT:/api/nodes/setconfig",
  "POST:/api/tools/install",
  "DELETE:/api/tools/uninstall",
  "PUT:/api/tools/setenabled",
  "PUT:/api/tools/setconfig",
  "POST:/api/ext/install",
  "DELETE:/api/ext/uninstall",
  "PUT:/api/ext/setenabled",
  "PUT:/api/ext/setconfig",
  "POST:/api/skills/install",
  "DELETE:/api/skills/uninstall",
  "PUT:/api/skills/setenabled",
  "PUT:/api/skills/save",
  "POST:/api/agents/install",
  "DELETE:/api/agents/uninstall",
  "PUT:/api/agents/setenabled",
  "PUT:/api/agents/save",
  "PUT:/api/agents/a2a/settings",
  "POST:/api/agents/remote/connect",
  "DELETE:/api/agents/remote/remove",
]);

function fail(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function accountKey(value: string) {
  return value.normalize("NFKC").toLowerCase();
}

function readCookie(req: Request, name: string) {
  const values = (req.get("cookie") ?? "").split(";").map(item => item.trim()).filter(item => item.startsWith(`${name}=`));
  return values.length === 1 ? values[0]!.slice(name.length + 1) : "";
}

function cookieOptions(req: Request) {
  return {
    httpOnly: true,
    sameSite: "strict" as const,
    secure: req.secure,
    path: "/",
  };
}

function setSessionCookie(req: Request, res: Response, token: string) {
  res.cookie(localSessionCookie, token, { ...cookieOptions(req), maxAge: sessionTtlMs });
}

function clearSessionCookie(req: Request, res: Response) {
  res.clearCookie(localSessionCookie, cookieOptions(req));
}

function isLoopbackAddress(address: string | undefined) {
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address ?? "");
}

export function getInternalAuthHeaders(): Record<string, string> {
  return { [internalAuthHeader]: internalSecret };
}

export function isInternalLocalRequest(req: Request): boolean {
  if (!isLoopbackAddress(req.socket.remoteAddress)) return false;
  const header = req.get(internalAuthHeader);
  if (!header || header.length !== internalSecret.length) return false;
  const actual = createHash("sha256").update(header).digest();
  return actual.length === internalSecretDigest.length && timingSafeEqual(actual, internalSecretDigest);
}

function assertLocalAuthMode() {
  if (isMultiTenantEnabled()) fail("多租户模式已启用，请使用多租户账号体系", 409);
}

function accessPath(req: Request) {
  const raw = req.path;
  let decoded: string;
  try { decoded = decodeURIComponent(raw); }
  catch { fail("请求路径无效", 400); }
  const normalized = posix.normalize(decoded.replaceAll("\\", "/"));
  const protectedPath = /^\/(api|mcp|a2a)(?:\/|$|%)/i;
  if (![raw, decoded, normalized].some(path => protectedPath.test(path))) return null;
  if (raw !== decoded || /[^\x21-\x7e]|\\/.test(raw) || raw.includes("//") || raw.split("/").some(part => part === "." || part === "..")) {
    fail("请求路径无效", 400);
  }
  return decoded.toLowerCase().replace(/\/+$/, "");
}

function isAdminOnlyRoute(method: string, path: string) {
  if (path.startsWith("/api/multitenant/") && `${method}:${path}` !== "GET:/api/multitenant/user/session") return true;
  if (adminOnlyPrefixes.some(prefix => path.startsWith(prefix))) return true;
  if (adminOnlyExactRoutes.has(`${method}:${path}`)) return true;
  return false;
}

let databasePromise: Promise<Database> | undefined;
let dummyPasswordHash: Promise<string> | undefined;
let writeQueue = Promise.resolve();

function serial<T>(action: () => Promise<T>) {
  const current = writeQueue.then(action);
  writeQueue = current.then(() => {}, () => {});
  return current;
}

function getDummyHash() {
  return dummyPasswordHash ??= Bun.password.hash("toonflow-local-auth-dummy-password", { algorithm: "argon2id" });
}

async function getDatabase() {
  if (databasePromise) return databasePromise;
  const opening = (async () => {
    const dataDirectory = dirname(conf.path);
    await mkdir(dataDirectory, { recursive: true });
    const filePath = resolve(dataDirectory, "localAuth.sqlite");
    const info = await lstat(filePath).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!info) {
      try {
        await (await open(filePath, "wx", 0o600)).close();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    } else if (!info.isFile() || info.isSymbolicLink()) {
      fail("本地认证数据库必须是普通文件", 500);
    }
    const db = new Database(filePath, { create: false, strict: true });
    db.run("PRAGMA journal_mode = WAL");
    db.run(`CREATE TABLE IF NOT EXISTS "localAuthUsers" (
      "id" TEXT PRIMARY KEY,
      "userName" TEXT NOT NULL,
      "userNameKey" TEXT NOT NULL UNIQUE,
      "role" TEXT NOT NULL CHECK ("role" IN ('admin', 'user')),
      "passwordHash" TEXT NOT NULL,
      "disabled" INTEGER NOT NULL DEFAULT 0,
      "authVersion" INTEGER NOT NULL DEFAULT 0,
      "failedAttempts" INTEGER NOT NULL DEFAULT 0,
      "lockedUntil" INTEGER NOT NULL DEFAULT 0,
      "createdAt" INTEGER NOT NULL,
      "lastLoginAt" INTEGER NOT NULL DEFAULT 0
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS "localAuthSessions" (
      "tokenHash" TEXT PRIMARY KEY,
      "userId" TEXT NOT NULL,
      "authVersion" INTEGER NOT NULL DEFAULT 0,
      "expiresAt" INTEGER NOT NULL,
      "createdAt" INTEGER NOT NULL
    )`);
    db.run(`CREATE INDEX IF NOT EXISTS "localAuthSessionsUserId" ON "localAuthSessions" ("userId")`);
    db.run(`CREATE TABLE IF NOT EXISTS "localAuthSettings" (
      "id" INTEGER PRIMARY KEY,
      "registrationEnabled" INTEGER NOT NULL DEFAULT 0
    )`);
    db.run(`INSERT OR IGNORE INTO "localAuthSettings" ("id", "registrationEnabled") VALUES (1, 0)`);
    db.run(`CREATE TABLE IF NOT EXISTS "localAuthUserSettings" (
      "userId" TEXT PRIMARY KEY,
      "data" TEXT NOT NULL,
      "revision" INTEGER NOT NULL DEFAULT 0
    )`);
    return db;
  })();
  databasePromise = opening;
  try {
    return await opening;
  } catch (error) {
    if (databasePromise === opening) databasePromise = undefined;
    throw error;
  }
}

function toPublicUser(row: Pick<UserRow, "id" | "userName" | "role">): LocalAuthUser {
  return { id: row.id, userName: row.userName, role: row.role };
}

function toManagedUser(row: UserRow): LocalManagedUser {
  return {
    id: row.id,
    userName: row.userName,
    role: row.role,
    disabled: row.disabled === 1,
    createdAt: row.createdAt,
    lastLoginAt: row.lastLoginAt,
  };
}

function isInitialized(db: Database) {
  const row = db.query<{ total: number }, []>(`SELECT COUNT(*) AS total FROM "localAuthUsers" WHERE "role" = 'admin'`).get();
  return (row?.total ?? 0) > 0;
}

function getRegistrationEnabled(db: Database) {
  const row = db.query<{ registrationEnabled: number }, []>(`SELECT "registrationEnabled" FROM "localAuthSettings" WHERE "id" = 1`).get();
  return row?.registrationEnabled === 1;
}

function createSessionRecord(db: Database, userId: string, authVersion: number) {
  const now = Date.now();
  const token = randomBytes(32).toString("hex");
  db.query(`INSERT INTO "localAuthSessions" ("tokenHash", "userId", "authVersion", "expiresAt", "createdAt") VALUES (?, ?, ?, ?, ?)`)
    .run(digest(token), userId, authVersion, now + sessionTtlMs, now);
  return token;
}

export async function authenticateLocalRequest(req: Request): Promise<LocalAuthUser | null> {
  const token = readCookie(req, localSessionCookie);
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const db = await getDatabase();
  const session = db.query<SessionRow, [string]>(
    `SELECT "tokenHash", "userId", "authVersion", "expiresAt" FROM "localAuthSessions" WHERE "tokenHash" = ?`,
  ).get(digest(token));
  if (!session || session.expiresAt <= Date.now()) return null;
  const user = db.query<UserRow, [string]>(`SELECT * FROM "localAuthUsers" WHERE "id" = ?`).get(session.userId);
  if (!user || user.disabled === 1 || user.authVersion !== session.authVersion) return null;
  return toPublicUser(user);
}

export async function activeLocalIdentity(id: string) {
  const db = await getDatabase();
  return db.query<Pick<LocalAuthUser, "id" | "role">, [string]>(
    `SELECT "id", "role" FROM "localAuthUsers" WHERE "id" = ? AND "disabled" = 0`,
  ).get(id);
}

export function requestLocalUser(req: Request): LocalAuthUser | undefined {
  return req.res?.locals.localAuthUser as LocalAuthUser | undefined;
}

export function requireLocalUser(req: Request): LocalAuthUser {
  const user = requestLocalUser(req);
  if (!user) fail("请先登录本地账号", 401);
  return user;
}

export function requireLocalAdmin(req: Request): LocalAuthUser {
  const user = requireLocalUser(req);
  if (user.role !== "admin") fail("仅本地管理员可执行此操作", 403);
  return user;
}

export async function readLocalUserSettings(userId: string): Promise<{ settings: Record<string, unknown>; revision: number }> {
  const db = await getDatabase();
  const row = db.query<UserSettingsRow, [string]>(`SELECT "userId", "data", "revision" FROM "localAuthUserSettings" WHERE "userId" = ?`).get(userId);
  if (!row) return { settings: {}, revision: 0 };
  try {
    const parsed = JSON.parse(row.data);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { settings: parsed as Record<string, unknown>, revision: row.revision };
    }
  } catch { /* 数据损坏时回退为空设置。 */ }
  return { settings: {}, revision: row.revision };
}

export function writeLocalUserSettings(userId: string, settings: Record<string, unknown>, expectedRevision?: number) {
  return serial(async () => {
    const db = await getDatabase();
    return db.transaction(() => {
      const row = db.query<UserSettingsRow, [string]>(`SELECT "userId", "data", "revision" FROM "localAuthUserSettings" WHERE "userId" = ?`).get(userId);
      const currentRevision = row?.revision ?? 0;
      if (expectedRevision !== undefined && currentRevision !== expectedRevision) {
        fail("设置已在其他标签页更新，请刷新后重试", 409);
      }
      const nextRevision = currentRevision + 1;
      const serialized = JSON.stringify(settings);
      db.query(
        `INSERT INTO "localAuthUserSettings" ("userId", "data", "revision") VALUES (?, ?, ?)
         ON CONFLICT("userId") DO UPDATE SET "data" = excluded."data", "revision" = excluded."revision"`,
      ).run(userId, serialized, nextRevision);
      return { settings, revision: nextRevision };
    }).immediate();
  });
}

export async function getSession(req: Request) {
  assertAppRequest(req);
  const db = await getDatabase();
  const initialized = isInitialized(db);
  const registrationEnabled = getRegistrationEnabled(db);
  const user = initialized ? await authenticateLocalRequest(req) : null;
  return {
    initialized,
    canSetup: !initialized && canSetup(req),
    authenticated: !!user,
    registrationEnabled,
    user,
  };
}

export function setupAdmin(req: Request, res: Response, userName: string, password: string) {
  assertAppRequest(req);
  assertLocalAuthMode();
  if (!canSetup(req)) fail("请在服务主机上创建首个本地管理员账号", 403);
  const account = localAccountSchema.parse(userName);
  localPasswordSchema.parse(password);
  return serial(async () => {
    const db = await getDatabase();
    if (isInitialized(db)) fail("本地管理员已初始化，请直接登录", 409);
    const passwordHash = await Bun.password.hash(password, { algorithm: "argon2id" });
    const now = Date.now();
    const user: LocalAuthUser = { id: randomUUID(), userName: account, role: "admin" };
    const token = db.transaction(() => {
      if (isInitialized(db)) fail("本地管理员已初始化，请直接登录", 409);
      db.query(
        `INSERT INTO "localAuthUsers" ("id", "userName", "userNameKey", "role", "passwordHash", "disabled", "authVersion", "failedAttempts", "lockedUntil", "createdAt", "lastLoginAt")
         VALUES (?, ?, ?, 'admin', ?, 0, 0, 0, 0, ?, ?)`,
      ).run(user.id, user.userName, accountKey(account), passwordHash, now, now);
      return createSessionRecord(db, user.id, 0);
    }).immediate();
    setSessionCookie(req, res, token);
    return {
      initialized: true,
      authenticated: true,
      registrationEnabled: getRegistrationEnabled(db),
      user,
    };
  });
}

export function login(req: Request, res: Response, userName: string, password: string) {
  assertAppRequest(req);
  assertLocalAuthMode();
  const account = localAccountSchema.parse(userName);
  localPasswordSchema.parse(password);
  return serial(async () => {
    const db = await getDatabase();
    if (!isInitialized(db)) fail("请先初始化本地管理员账号", 409);
    const key = accountKey(account);
    const row = db.query<UserRow, [string]>(`SELECT * FROM "localAuthUsers" WHERE "userNameKey" = ?`).get(key);
    const now = Date.now();
    // 统一执行 Argon2id 校验，避免通过响应耗时差异枚举账号存在性、禁用状态或锁定状态。
    const hashToCheck = row?.passwordHash ?? await getDummyHash();
    const matched = await Bun.password.verify(password, hashToCheck);
    if (row && row.lockedUntil > now) fail("登录尝试次数过多，请稍后重试", 429);
    if (!row || !matched) {
      if (row) {
        const attempts = row.failedAttempts + 1;
        const multiplier = Math.min(maxLockMultiplier, 2 ** Math.max(0, Math.floor((attempts - maxFailedAttempts) / maxFailedAttempts)));
        const lockedUntil = attempts >= maxFailedAttempts && attempts % maxFailedAttempts === 0
          ? now + lockDurationMs * multiplier
          : 0;
        db.query(`UPDATE "localAuthUsers" SET "failedAttempts" = ?, "lockedUntil" = ? WHERE "id" = ?`)
          .run(attempts, lockedUntil, row.id);
      }
      fail("账号或密码错误", 401);
    }
    if (row.disabled === 1) fail("该账号已被禁用，请联系管理员", 403);
    const token = db.transaction(() => {
      db.query(`UPDATE "localAuthUsers" SET "failedAttempts" = 0, "lockedUntil" = 0, "lastLoginAt" = ? WHERE "id" = ?`)
        .run(now, row.id);
      return createSessionRecord(db, row.id, row.authVersion);
    }).immediate();
    setSessionCookie(req, res, token);
    return {
      initialized: true,
      authenticated: true,
      registrationEnabled: getRegistrationEnabled(db),
      user: toPublicUser(row),
    };
  });
}

export function register(req: Request, res: Response, userName: string, password: string) {
  assertAppRequest(req);
  assertLocalAuthMode();
  const account = localAccountSchema.parse(userName);
  localPasswordSchema.parse(password);
  return serial(async () => {
    const db = await getDatabase();
    if (!isInitialized(db)) fail("请先初始化本地管理员账号", 409);
    if (!getRegistrationEnabled(db)) fail("当前已关闭本地自主注册，请联系管理员创建账号", 403);
    const key = accountKey(account);
    const existing = db.query<{ id: string }, [string]>(`SELECT "id" FROM "localAuthUsers" WHERE "userNameKey" = ?`).get(key);
    if (existing) fail("账号已存在，请使用其他名称", 409);
    const passwordHash = await Bun.password.hash(password, { algorithm: "argon2id" });
    const now = Date.now();
    const user: LocalAuthUser = { id: randomUUID(), userName: account, role: "user" };
    const token = db.transaction(() => {
      db.query(
        `INSERT INTO "localAuthUsers" ("id", "userName", "userNameKey", "role", "passwordHash", "disabled", "authVersion", "failedAttempts", "lockedUntil", "createdAt", "lastLoginAt")
         VALUES (?, ?, ?, 'user', ?, 0, 0, 0, 0, ?, ?)`,
      ).run(user.id, user.userName, key, passwordHash, now, now);
      return createSessionRecord(db, user.id, 0);
    }).immediate();
    setSessionCookie(req, res, token);
    return {
      initialized: true,
      authenticated: true,
      registrationEnabled: true,
      user,
    };
  });
}

export async function logout(req: Request, res: Response) {
  assertAppRequest(req);
  const token = readCookie(req, localSessionCookie);
  if (/^[a-f0-9]{64}$/.test(token)) {
    const db = await getDatabase();
    db.query(`DELETE FROM "localAuthSessions" WHERE "tokenHash" = ?`).run(digest(token));
  }
  clearSessionCookie(req, res);
  return { authenticated: false, user: null };
}

export function changePassword(req: Request, res: Response, currentPassword: string, nextPassword: string) {
  assertAppRequest(req);
  assertLocalAuthMode();
  const actor = requireLocalUser(req);
  localPasswordSchema.parse(currentPassword);
  localPasswordSchema.parse(nextPassword);
  if (currentPassword === nextPassword) fail("新密码不能与当前密码相同", 400);
  return serial(async () => {
    const db = await getDatabase();
    const row = db.query<UserRow, [string]>(`SELECT * FROM "localAuthUsers" WHERE "id" = ?`).get(actor.id);
    if (!row || row.disabled === 1) fail("账号不存在或已禁用", 401);
    const matched = await Bun.password.verify(currentPassword, row.passwordHash);
    if (!matched) fail("当前密码不正确", 400);
    const nextHash = await Bun.password.hash(nextPassword, { algorithm: "argon2id" });
    const nextVersion = row.authVersion + 1;
    const token = db.transaction(() => {
      db.query(`UPDATE "localAuthUsers" SET "passwordHash" = ?, "authVersion" = ?, "failedAttempts" = 0, "lockedUntil" = 0 WHERE "id" = ?`)
        .run(nextHash, nextVersion, row.id);
      db.query(`DELETE FROM "localAuthSessions" WHERE "userId" = ?`).run(row.id);
      return createSessionRecord(db, row.id, nextVersion);
    }).immediate();
    setSessionCookie(req, res, token);
    return { updated: true };
  });
}

export async function listUsers(req: Request) {
  assertAppRequest(req);
  assertLocalAuthMode();
  requireLocalAdmin(req);
  const db = await getDatabase();
  const rows = db.query<UserRow, []>(`SELECT * FROM "localAuthUsers" ORDER BY CASE WHEN "role" = 'admin' THEN 0 ELSE 1 END, "createdAt" ASC`).all();
  return {
    items: rows.map(toManagedUser),
    registrationEnabled: getRegistrationEnabled(db),
  };
}

export function createUser(req: Request, userName: string, password: string, role: LocalAuthRole = "user") {
  assertAppRequest(req);
  assertLocalAuthMode();
  requireLocalAdmin(req);
  const account = localAccountSchema.parse(userName);
  localPasswordSchema.parse(password);
  const validRole = localRoleSchema.parse(role);
  return serial(async () => {
    const db = await getDatabase();
    const key = accountKey(account);
    const existing = db.query<{ id: string }, [string]>(`SELECT "id" FROM "localAuthUsers" WHERE "userNameKey" = ?`).get(key);
    if (existing) fail("账号已存在，请使用其他名称", 409);
    const passwordHash = await Bun.password.hash(password, { algorithm: "argon2id" });
    const now = Date.now();
    const id = randomUUID();
    db.query(
      `INSERT INTO "localAuthUsers" ("id", "userName", "userNameKey", "role", "passwordHash", "disabled", "authVersion", "failedAttempts", "lockedUntil", "createdAt", "lastLoginAt")
       VALUES (?, ?, ?, ?, ?, 0, 0, 0, 0, ?, 0)`,
    ).run(id, account, key, validRole, passwordHash, now);
    const row = db.query<UserRow, [string]>(`SELECT * FROM "localAuthUsers" WHERE "id" = ?`).get(id)!;
    return toManagedUser(row);
  });
}

export function updateUser(req: Request, id: string, patch: { disabled?: boolean; role?: LocalAuthRole }) {
  assertAppRequest(req);
  assertLocalAuthMode();
  const actor = requireLocalAdmin(req);
  const userId = localUserIdSchema.parse(id);
  return serial(async () => {
    const db = await getDatabase();
    const row = db.query<UserRow, [string]>(`SELECT * FROM "localAuthUsers" WHERE "id" = ?`).get(userId);
    if (!row) fail("账号不存在", 404);
    const nextDisabled = patch.disabled ?? (row.disabled === 1);
    const nextRole = patch.role ?? row.role;
    if (row.id === actor.id && (nextDisabled || nextRole !== "admin")) {
      fail("不能禁用或取消当前登录管理员的权限", 400);
    }
    if (row.role === "admin" && row.disabled === 0 && (nextDisabled || nextRole !== "admin")) {
      const activeAdmins = db.query<{ total: number }, []>(
        `SELECT COUNT(*) AS total FROM "localAuthUsers" WHERE "role" = 'admin' AND "disabled" = 0`,
      ).get()?.total ?? 0;
      if (activeAdmins <= 1) fail("至少需要保留一个启用的本地管理员账号", 400);
    }
    const invalidateSession = nextDisabled || nextRole !== row.role;
    db.transaction(() => {
      db.query(`UPDATE "localAuthUsers" SET "disabled" = ?, "role" = ?, "authVersion" = "authVersion" + ? WHERE "id" = ?`)
        .run(nextDisabled ? 1 : 0, nextRole, invalidateSession ? 1 : 0, row.id);
      if (invalidateSession) db.query(`DELETE FROM "localAuthSessions" WHERE "userId" = ?`).run(row.id);
    }).immediate();
    const updated = db.query<UserRow, [string]>(`SELECT * FROM "localAuthUsers" WHERE "id" = ?`).get(row.id)!;
    return toManagedUser(updated);
  });
}

export function resetUserPassword(req: Request, id: string, password: string) {
  assertAppRequest(req);
  assertLocalAuthMode();
  const actor = requireLocalAdmin(req);
  const userId = localUserIdSchema.parse(id);
  localPasswordSchema.parse(password);
  if (userId === actor.id) fail("请使用上方的修改密码表单修改当前账号密码", 400);
  return serial(async () => {
    const db = await getDatabase();
    const row = db.query<UserRow, [string]>(`SELECT * FROM "localAuthUsers" WHERE "id" = ?`).get(userId);
    if (!row) fail("账号不存在", 404);
    const passwordHash = await Bun.password.hash(password, { algorithm: "argon2id" });
    db.transaction(() => {
      db.query(`UPDATE "localAuthUsers" SET "passwordHash" = ?, "failedAttempts" = 0, "lockedUntil" = 0, "authVersion" = "authVersion" + 1 WHERE "id" = ?`)
        .run(passwordHash, row.id);
      db.query(`DELETE FROM "localAuthSessions" WHERE "userId" = ?`).run(row.id);
    }).immediate();
    return { updated: true };
  });
}

export function removeUser(req: Request, id: string) {
  assertAppRequest(req);
  assertLocalAuthMode();
  const actor = requireLocalAdmin(req);
  const userId = localUserIdSchema.parse(id);
  return serial(async () => {
    const db = await getDatabase();
    const row = db.query<UserRow, [string]>(`SELECT * FROM "localAuthUsers" WHERE "id" = ?`).get(userId);
    if (!row) fail("账号不存在", 404);
    if (row.id === actor.id) fail("不能删除当前登录的管理员账号", 400);
    if (row.role === "admin" && row.disabled === 0) {
      const activeAdmins = db.query<{ total: number }, []>(
        `SELECT COUNT(*) AS total FROM "localAuthUsers" WHERE "role" = 'admin' AND "disabled" = 0`,
      ).get()?.total ?? 0;
      if (activeAdmins <= 1) fail("至少需要保留一个启用的本地管理员账号", 400);
    }
    db.transaction(() => {
      db.query(`DELETE FROM "localAuthSessions" WHERE "userId" = ?`).run(row.id);
      db.query(`DELETE FROM "localAuthUserSettings" WHERE "userId" = ?`).run(row.id);
      db.query(`DELETE FROM "localAuthUsers" WHERE "id" = ?`).run(row.id);
    }).immediate();
    return { removed: true };
  });
}

export function updateSettings(req: Request, registrationEnabled: boolean) {
  assertAppRequest(req);
  assertLocalAuthMode();
  requireLocalAdmin(req);
  const enabled = z.boolean().parse(registrationEnabled);
  return serial(async () => {
    const db = await getDatabase();
    db.query(`UPDATE "localAuthSettings" SET "registrationEnabled" = ? WHERE "id" = 1`).run(enabled ? 1 : 0);
    return { registrationEnabled: enabled };
  });
}

export async function localAuthAccess(req: Request, res: Response, next: NextFunction) {
  if (isMultiTenantEnabled()) return next();
  if (req.method === "OPTIONS") return next();
  const path = accessPath(req);
  if (path === null) return next();
  // MCP 与 A2A 由各自协议中间件校验专用凭证。
  if (path === "/mcp" || path.startsWith("/mcp/") || path === "/a2a" || path.startsWith("/a2a/")) return next();
  // 本机内部受信任组件（如 MCP appOperation）通过进程级随机密钥鉴权。
  if (isInternalLocalRequest(req)) {
    res.locals.localAuthUser = { id: "internal-local-admin", userName: "internal", role: "admin" } satisfies LocalAuthUser;
    return next();
  }
  // 桌面宿主会话允许继续访问多租户与桌面管理接口，防止关闭多租户后主窗口被 401 锁死。
  if (authenticateHost(req) && (path.startsWith("/api/multitenant/") || path.startsWith("/api/desktop/"))) {
    return next();
  }
  const method = req.method.toUpperCase();
  if (publicApiRoutes.has(`${method}:${path}`)) return next();
  const user = await authenticateLocalRequest(req);
  if (!user) fail("请先登录本地账号", 401);
  res.locals.localAuthUser = user;
  if (user.role !== "admin" && isAdminOnlyRoute(method, path)) {
    fail("仅本地管理员可执行此操作", 403);
  }
  return localIdentityContext.run(user, next);
}
