import { Router } from "express";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", validateFields(u.comfyUi.connectionSchema.shape), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const connection = u.comfyUi.connectionSchema.parse(req.body);
  res.json(success(await u.comfyUi.inspect(connection)));
});
