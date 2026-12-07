import { Router } from "express";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { localPasswordSchema } from "@/utils/localAuth";

const router = Router();

export default router.post("/", validateFields({
  currentPassword: localPasswordSchema,
  nextPassword: localPasswordSchema,
}), async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(success(await u.localAuth.changePassword(req, res, req.body.currentPassword, req.body.nextPassword), "密码已修改"));
});
