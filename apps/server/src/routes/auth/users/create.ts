import { Router } from "express";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { localAccountSchema, localPasswordSchema, localRoleSchema } from "@/utils/localAuth";

const router = Router();

export default router.post("/", validateFields({
  userName: localAccountSchema,
  password: localPasswordSchema,
  role: localRoleSchema.optional(),
}), async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(success(await u.localAuth.createUser(req, req.body.userName, req.body.password, req.body.role), "本地账号已创建"));
});
