import { AsyncLocalStorage } from "node:async_hooks";

export const localRoleContext = new AsyncLocalStorage<"admin" | "user">();
export const localSessionCookie = "toonflowLocalSession";
