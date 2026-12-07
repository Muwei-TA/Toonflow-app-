import { Router } from "express";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { localUserIdSchema } from "@/utils/localAuth";

const router = Router();

export default router.post("/", validateFields({
  id: localUserIdSchema,
}), async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(success(await u.localAuth.removeUser(req, req.body.id), "本地账号已删除"));
});
