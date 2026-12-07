import { Router } from "express";
import u from "@/utils";
import { success } from "@/lib/responseFormat";

const router = Router();

export default router.post("/", async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(success(await u.localAuth.logout(req, res), "已退出登录"));
});
