import { Router } from "express";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { localAccountSchema, localPasswordSchema } from "@/utils/localAuth";

const router = Router();

export default router.post("/", validateFields({
  userName: localAccountSchema,
  password: localPasswordSchema,
}), async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(success(await u.localAuth.setupAdmin(req, res, req.body.userName, req.body.password), "本地管理员账号已创建"));
});
