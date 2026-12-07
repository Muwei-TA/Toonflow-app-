<template>
  <el-dialog
    v-model="visible"
    title="官方插件市场认证"
    width="min(460px, 92vw)"
    alignCenter
    appendToBody
    destroyOnClose
    :closeOnClickModal="false"
    :closeOnPressEscape="!saving"
    :showClose="!saving">
    <div class="marketAuthBody">
      <el-alert
        class="scopeNotice"
        type="info"
        :closable="false"
        showIcon
        title="此认证仅用于浏览、收藏、安装和上传官方插件市场，不会启用官方充值、钱包、广告或云端模型服务。" />

      <div v-if="pluginMarketToken" class="connectedCard">
        <div class="connectedInfo">
          <strong>当前已连接官方插件市场</strong>
          <span v-if="pluginMarketUserName">账号：{{ pluginMarketUserName }}</span>
          <span v-else>已配置自定义 Bearer Token</span>
        </div>
        <el-button type="danger" plain size="small" :loading="saving" @click="disconnect">断开认证</el-button>
      </div>

      <el-segmented v-model="authMode" class="modeSwitch" :options="modeOptions" block :disabled="saving" ariaLabel="认证方式" />

      <el-form v-if="authMode === 'login'" :model="loginForm" labelPosition="top" :disabled="saving" @submit.prevent="submitLogin">
        <el-form-item label="官方账号（手机号或邮箱）" required>
          <el-input v-model="loginForm.userName" placeholder="请输入官方市场账号" autocomplete="username" maxlength="320" />
        </el-form-item>
        <el-form-item label="密码" required>
          <el-input v-model="loginForm.password" type="password" showPassword placeholder="请输入密码" autocomplete="current-password" maxlength="4096" />
        </el-form-item>
        <el-form-item label="图形验证码" required>
          <div class="captchaRow">
            <el-input v-model="loginForm.captcha" placeholder="请输入右侧验证码" maxlength="128" />
            <button class="captchaButton" type="button" :disabled="captchaLoading || saving" title="点击刷新验证码" aria-label="刷新图形验证码" @click="loadCaptcha">
              <img v-if="captchaImageUrl" class="captchaImage" :src="captchaImageUrl" alt="图形验证码" />
              <span v-else class="captchaPlaceholder">{{ captchaLoading ? "加载中…" : "点击获取" }}</span>
            </button>
          </div>
        </el-form-item>
        <el-alert v-if="errorMessage" class="authError" :title="errorMessage" type="error" :closable="false" showIcon />
        <el-button class="submitButton" type="primary" nativeType="submit" :loading="saving">登录并连接插件市场</el-button>
      </el-form>

      <el-form v-else :model="tokenForm" labelPosition="top" :disabled="saving" @submit.prevent="submitToken">
        <el-form-item label="官方市场 Bearer Token" required>
          <el-input
            v-model="tokenForm.token"
            type="textarea"
            :rows="3"
            resize="none"
            dir="ltr"
            placeholder="请粘贴官方插件市场访问 Token（无需包含 Bearer 前缀）" />
        </el-form-item>
        <el-form-item label="备注名称（可选）">
          <el-input v-model="tokenForm.userName" placeholder="例如：个人市场账号" maxlength="200" />
        </el-form-item>
        <el-alert v-if="errorMessage" class="authError" :title="errorMessage" type="error" :closable="false" showIcon />
        <el-button class="submitButton" type="primary" nativeType="submit" :loading="saving">保存 Token 并连接</el-button>
      </el-form>
    </div>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { translate } from "@toonflow/i18n/vue";
import type { Captcha, Login } from "@toonflow/server/channel";
import http from "@/lib/http";
import { pluginMarketToken, pluginMarketUserName, saveSettings } from "@/stores/settings";

const visible = defineModel<boolean>({ default: false });
const emit = defineEmits<{ authenticated: [] }>();
const authMode = ref<"login" | "token">("login");
const saving = ref(false);
const captchaLoading = ref(false);
const errorMessage = ref("");
const captchaSvg = ref("");
const originalCaptcha = ref("");
let captchaController: AbortController | undefined;

const modeOptions = computed(() => [
  { label: translate("官方账号登录"), value: "login" },
  { label: translate("手动填写 Token"), value: "token" },
]);

const captchaImageUrl = computed(() =>
  captchaSvg.value ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(captchaSvg.value)}` : "",
);

const loginForm = reactive({
  userName: "",
  password: "",
  captcha: "",
});

const tokenForm = reactive({
  token: "",
  userName: "",
});

watch(visible, open => {
  errorMessage.value = "";
  captchaSvg.value = "";
  originalCaptcha.value = "";
  if (open) {
    loginForm.password = "";
    loginForm.captcha = "";
    tokenForm.token = "";
    tokenForm.userName = pluginMarketUserName.value;
    if (authMode.value === "login") void loadCaptcha();
  } else {
    captchaController?.abort();
  }
});

watch(authMode, mode => {
  errorMessage.value = "";
  if (visible.value && mode === "login" && !captchaSvg.value) void loadCaptcha();
});

onBeforeUnmount(() => captchaController?.abort());

async function loadCaptcha() {
  captchaController?.abort();
  const controller = new AbortController();
  captchaController = controller;
  captchaLoading.value = true;
  errorMessage.value = "";
  try {
    const result = await http<Captcha>({
      method: "GET",
      url: "/api/channel/user/getCaptcha",
      signal: controller.signal,
    });
    if (controller.signal.aborted) return;
    captchaSvg.value = result.svg;
    originalCaptcha.value = result.captcha;
    loginForm.captcha = "";
  } catch (error) {
    if (!controller.signal.aborted) {
      errorMessage.value = error instanceof Error ? error.message : translate("获取图形验证码失败，请重试");
    }
  } finally {
    if (captchaController === controller) captchaLoading.value = false;
  }
}

async function submitLogin() {
  if (saving.value) return;
  const userName = loginForm.userName.trim();
  const captcha = loginForm.captcha.trim();
  if (!userName) { errorMessage.value = translate("请输入手机号或邮箱"); return; }
  if (!loginForm.password) { errorMessage.value = translate("请输入密码"); return; }
  if (!captcha || !originalCaptcha.value) { errorMessage.value = translate("请输入图形验证码"); return; }
  saving.value = true;
  errorMessage.value = "";
  try {
    const result = await http<Login>({
      method: "POST",
      url: "/api/channel/user/login",
      data: {
        userName,
        password: loginForm.password,
        captcha,
        originalCaptcha: originalCaptcha.value,
      },
    });
    await saveSettings(() => ({
      pluginMarketAuth: {
        token: result.token,
        userName: result.info.userName || userName,
      },
    }));
    ElMessage.success("已连接官方插件市场");
    emit("authenticated");
    visible.value = false;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : translate("登录失败，请重试");
    void loadCaptcha();
  } finally {
    saving.value = false;
  }
}

async function submitToken() {
  if (saving.value) return;
  const rawToken = tokenForm.token.trim().replace(/^Bearer\s+/i, "");
  if (!rawToken) {
    errorMessage.value = translate("请输入有效的 Bearer Token");
    return;
  }
  saving.value = true;
  errorMessage.value = "";
  try {
    await saveSettings(() => ({
      pluginMarketAuth: {
        token: rawToken,
        ...(tokenForm.userName.trim() ? { userName: tokenForm.userName.trim() } : {}),
      },
    }));
    ElMessage.success("官方插件市场 Token 已保存");
    emit("authenticated");
    visible.value = false;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : translate("保存失败，请重试");
  } finally {
    saving.value = false;
  }
}

async function disconnect() {
  if (saving.value) return;
  saving.value = true;
  errorMessage.value = "";
  try {
    await saveSettings(() => ({ pluginMarketAuth: null }));
    ElMessage.success("已断开官方插件市场认证");
    visible.value = false;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : translate("断开认证失败，请重试");
  } finally {
    saving.value = false;
  }
}
</script>

<style lang="scss" scoped>
.marketAuthBody {
  display: flex;
  flex-direction: column;
  gap: 14px;

  .scopeNotice {
    margin: 0;
  }

  .connectedCard {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 12px;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: var(--ui-radius);
    background: var(--el-fill-color-light);

    .connectedInfo {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;

      strong {
        font-size: 13px;
        color: var(--el-text-color-primary);
      }

      span {
        font-size: 12px;
        color: var(--el-text-color-secondary);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    }
  }

  .modeSwitch {
    width: 100%;
  }

  .captchaRow {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;

    .captchaButton {
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      width: 112px;
      height: 36px;
      padding: 0;
      border: 1px solid var(--el-border-color);
      border-radius: var(--el-border-radius-base);
      background: #fff;
      color: var(--el-text-color-secondary);
      font-size: 12px;
      cursor: pointer;
      overflow: hidden;

      &:hover:not(:disabled) {
        border-color: var(--el-color-primary);
      }

      .captchaImage {
        display: block;
        width: 100%;
        height: 100%;
        object-fit: contain;
      }
    }
  }

  .authError {
    margin-bottom: 12px;
  }

  .submitButton {
    width: 100%;
  }
}
</style>
