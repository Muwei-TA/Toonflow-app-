import { AsyncLocalStorage } from "node:async_hooks";

export type LocalIdentity = { id: string; role: "admin" | "user" };
export const localIdentityContext = new AsyncLocalStorage<LocalIdentity>();
export const localSessionCookie = "toonflowLocalSession";
