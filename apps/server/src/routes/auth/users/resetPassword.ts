import { Router } from "express";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { localPasswordSchema, localUserIdSchema } from "@/utils/localAuth";

const router = Router();

export default router.post("/", validateFields({
  id: localUserIdSchema,
  password: localPasswordSchema,
}), async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(success(await u.localAuth.resetUserPassword(req, req.body.id, req.body.password), "密码已重置"));
});
