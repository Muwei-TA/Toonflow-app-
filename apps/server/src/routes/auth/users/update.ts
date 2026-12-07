import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { localRoleSchema, localUserIdSchema } from "@/utils/localAuth";

const router = Router();

export default router.post("/", validateFields({
  id: localUserIdSchema,
  disabled: z.boolean().optional(),
  role: localRoleSchema.optional(),
}), async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(success(await u.localAuth.updateUser(req, req.body.id, { disabled: req.body.disabled, role: req.body.role }), "本地账号已更新"));
});
