<template>
  <main class="localAuthGate">
    <div class="pageLanguage"><languageSelect popover /></div>
    <section class="authPanel" aria-labelledby="localAuthTitle">
      <div class="authContent">
        <div class="authHeader">
          <h1 id="localAuthTitle">{{ pageTitle }}</h1>
          <p class="authDescription">{{ pageDescription }}</p>
        </div>

        <el-segmented
          v-if="localAuthInitialized && localRegistrationEnabled"
          v-model="mode"
          class="modeSwitch"
          :options="modeOptions"
          block
          :disabled="submitting"
          ariaLabel="登录或注册" />

        <el-form v-if="localAuthInitialized || localSetupAllowed" ref="formRef" class="authForm" :model="form" labelPosition="top" :disabled="submitting" @submit.prevent="submit">
          <el-form-item label="账号名称" required>
            <el-input
              v-model="form.userName"
              placeholder="请输入账号名称"
              autocomplete="username"
              maxlength="64"
              clearable />
          </el-form-item>
          <el-form-item label="登录密码" required>
            <el-input
              v-model="form.password"
              type="password"
              showPassword
              placeholder="请输入至少 8 位密码"
              :autocomplete="requireConfirm ? 'new-password' : 'current-password'"
              maxlength="128" />
          </el-form-item>
          <el-form-item v-if="requireConfirm" label="确认密码" required>
            <el-input
              v-model="form.confirmPassword"
              type="password"
              showPassword
              placeholder="请再次输入密码"
              autocomplete="new-password"
              maxlength="128" />
          </el-form-item>
          <el-alert v-if="errorMessage" class="authError" :title="errorMessage" type="error" :closable="false" showIcon />
          <el-button class="submitButton" type="primary" nativeType="submit" :loading="submitting">
            {{ submitLabel }}
          </el-button>
        </el-form>
      </div>

      <footer class="pageFooter">
        <p>© {{ new Date().getFullYear() }} Toonflow · 本地私有化服务</p>
      </footer>
    </section>

    <div class="artPanel" aria-hidden="true">
      <bg class="artBg" />
      <div class="artBrand">
        <span class="artLogo" v-html="logoSvg" />
        <span class="artName">Toonflow</span>
      </div>
    </div>
  </main>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { translate } from "@toonflow/i18n/vue";
import logoSvg from "@toonflow/assets/logo.svg?raw";
import bg from "@/pages/hello/bg.vue";
import languageSelect from "@/components/languageSelect.vue";
import {
  loadLocalSession,
  localAuthInitialized,
  localRegistrationEnabled,
  localSetupAllowed,
  loginLocal,
  registerLocal,
  setupLocalAdmin,
} from "@/stores/localAuth";

const emit = defineEmits<{ authenticated: [] }>();
const mode = ref<"login" | "register">("login");
const submitting = ref(false);
const errorMessage = ref("");
const form = reactive({
  userName: "",
  password: "",
  confirmPassword: "",
});

const modeOptions = computed(() => [
  { label: translate("本地登录"), value: "login" },
  { label: translate("注册账号"), value: "register" },
]);

const requireConfirm = computed(() => !localAuthInitialized.value || mode.value === "register");
const pageTitle = computed(() => {
  if (!localAuthInitialized.value) return translate("初始化本地管理员");
  return mode.value === "register" ? translate("注册本地账号") : translate("本地登录");
});
const pageDescription = computed(() => {
  if (!localAuthInitialized.value && !localSetupAllowed.value) return translate("请在服务主机上创建首个本地管理员账号");
  if (!localAuthInitialized.value) return translate("首次使用请创建本地管理员账号。所有账号、会话与配置数据仅保存在本机。");
  return mode.value === "register"
    ? translate("创建本地账号后即可直接登录并开始使用。")
    : translate("请使用本地账号登录以访问工作区。");
});
const submitLabel = computed(() => {
  if (!localAuthInitialized.value) return translate("创建管理员并登录");
  return mode.value === "register" ? translate("注册并登录") : translate("登录");
});

watch(mode, () => {
  errorMessage.value = "";
  form.confirmPassword = "";
});

function validateInput() {
  const userName = form.userName.trim();
  if (!userName) return translate("请输入账号名称");
  if (userName.length > 64) return translate("账号名称不能超过 64 个字符");
  if (/[\s\u0000-\u001f\u007f]/.test(userName)) return translate("账号名称不能包含空白或控制字符");
  if (form.password.length < 8) return translate("密码至少需要 8 位字符");
  if (form.password.length > 128) return translate("密码不能超过 128 位字符");
  if (requireConfirm.value && form.password !== form.confirmPassword) return translate("两次输入的密码不一致");
  return "";
}

async function submit() {
  if (submitting.value) return;
  const validationError = validateInput();
  if (validationError) {
    errorMessage.value = validationError;
    return;
  }
  submitting.value = true;
  errorMessage.value = "";
  try {
    const userName = form.userName.trim();
    if (!localAuthInitialized.value) await setupLocalAdmin(userName, form.password);
    else if (mode.value === "register") await registerLocal(userName, form.password);
    else await loginLocal(userName, form.password);
    emit("authenticated");
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : translate("认证失败，请重试");
    const status = error && typeof error === "object" && "status" in error ? Number((error as { status?: unknown }).status) : undefined;
    if (status === 409 || status === 403) {
      await loadLocalSession().catch(() => {});
      if (!localRegistrationEnabled.value && mode.value === "register") mode.value = "login";
    }
  } finally {
    submitting.value = false;
  }
}
</script>

<style lang="scss" scoped>
.localAuthGate {
  display: grid;
  grid-template-columns: 1fr 1fr;
  min-height: 100svh;
  padding: 8px;
  background: var(--el-bg-color);
  color: var(--el-text-color-primary);
  font-family: "Inter", "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;

  .pageLanguage {
    position: fixed;
    top: 16px;
    inset-inline-end: calc(50% + 8px);
    z-index: 2;
    max-width: calc(50% - 24px);
  }

  .authPanel {
    display: grid;
    grid-template-rows: 1fr auto;
    gap: 32px;
    min-width: 0;
    min-height: 544px;
    padding: 48px clamp(24px, 4.4vw, 64px);

    .authContent {
      grid-row: 1;
      align-self: center;
      justify-self: center;
      width: 100%;
      max-width: 400px;

      .authHeader {
        margin-bottom: 24px;
        text-align: center;

        h1 {
          margin: 0 0 10px;
          font-size: clamp(28px, 3vw, 36px);
          font-weight: 650;
          line-height: 1.35;
          letter-spacing: -0.6px;
        }

        .authDescription {
          margin: 0;
          color: var(--el-text-color-secondary);
          font-size: 14px;
          line-height: 1.75;
        }
      }

      .modeSwitch {
        width: 100%;
        margin-bottom: 20px;
      }

      .authForm {
        .authError {
          margin-bottom: 16px;
        }

        .submitButton {
          width: 100%;
          min-height: 42px;
          margin-top: 6px;
        }
      }
    }

    .pageFooter {
      grid-row: 2;
      align-self: end;
      color: var(--el-text-color-secondary);
      font-size: 12px;

      p {
        margin: 0;
        line-height: 1.6;
      }
    }
  }

  .artPanel {
    position: relative;
    min-width: 0;
    display: flex;
    align-items: flex-start;
    justify-content: flex-end;
    padding: 28px;
    border-radius: calc(var(--ui-radius) * 1.125);
    overflow: hidden;
    background: radial-gradient(ellipse at 76% 82%, #f3dcb1 0%, transparent 46%), radial-gradient(ellipse at 25% 52%, #667ab5 0%, transparent 52%),
      radial-gradient(ellipse at 90% 18%, #369889 0%, transparent 48%), linear-gradient(145deg, #123f38, #467f72 48%, #a8c9ad);

    .artBg {
      z-index: 0;
    }

    .artBrand {
      position: relative;
      z-index: 1;
      display: flex;
      align-items: center;
      gap: 12px;
      color: #fff;

      .artLogo {
        width: 44px;
        height: 44px;
        line-height: 0;

        :deep(svg) {
          display: block;
          width: 100%;
          height: 100%;
        }

        :deep(path) {
          fill: #fff;
        }
      }

      .artName {
        font-size: 30px;
        font-weight: 600;
        letter-spacing: 0.4px;
      }
    }
  }

  @media (max-width: 700px) {
    grid-template-columns: 1fr;

    .pageLanguage {
      inset-inline-end: 16px;
      max-width: calc(100% - 32px);
    }

    .authPanel {
      padding: 32px 20px;
    }

    .artPanel {
      display: none;
    }
  }
}
</style>
