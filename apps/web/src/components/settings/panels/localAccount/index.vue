<template>
  <div class="localAccount">
    <el-card class="accountCard" shadow="never">
      <div class="profileHeader">
        <div class="profileMeta">
          <div class="profileNameRow">
            <strong class="profileName">{{ localUser?.userName || "未登录" }}</strong>
            <el-tag v-if="localUser" :type="localUser.role === 'admin' ? 'primary' : 'info'" size="small" round>
              {{ localUser.role === "admin" ? "本地管理员" : "普通用户" }}
            </el-tag>
          </div>
          <p class="profileHint">账号凭证与登录会话仅保存在本机数据库，不上传或依赖任何外部官方服务。</p>
        </div>
        <el-button type="danger" plain :icon="IconLogout" :loading="loggingOut" @click="handleLogout">退出登录</el-button>
      </div>
    </el-card>

    <el-card class="accountCard" shadow="never">
      <template #header>
        <div class="cardTitle">修改密码</div>
      </template>
      <el-form class="passwordForm" :model="passwordForm" labelPosition="top" :disabled="passwordSaving" @submit.prevent="submitPasswordChange">
        <el-form-item label="当前密码" required>
          <el-input v-model="passwordForm.currentPassword" type="password" showPassword autocomplete="current-password" placeholder="请输入当前密码" />
        </el-form-item>
        <div class="passwordGrid">
          <el-form-item label="新密码" required>
            <el-input v-model="passwordForm.nextPassword" type="password" showPassword autocomplete="new-password" placeholder="至少 8 位字符" />
          </el-form-item>
          <el-form-item label="确认新密码" required>
            <el-input v-model="passwordForm.confirmPassword" type="password" showPassword autocomplete="new-password" placeholder="请再次输入新密码" />
          </el-form-item>
        </div>
        <el-alert v-if="passwordError" class="sectionAlert" :title="passwordError" type="error" :closable="false" showIcon />
        <el-button type="primary" nativeType="submit" :loading="passwordSaving">保存新密码</el-button>
      </el-form>
    </el-card>

    <el-card v-if="isAdmin" class="accountCard" shadow="never">
      <template #header>
        <div class="adminHeader">
          <div class="cardTitle">本地用户管理</div>
          <div class="adminActions">
            <label class="registrationToggle">
              <span>允许自主注册</span>
              <el-switch :modelValue="registrationEnabled" size="small" :loading="settingsSaving" aria-label="允许自主注册" @change="toggleRegistration($event === true)" />
            </label>
            <el-button type="primary" size="small" :icon="IconPlus" @click="openCreateDialog">新建用户</el-button>
          </div>
        </div>
      </template>

      <el-alert v-if="usersError" class="sectionAlert" :title="usersError" type="error" :closable="false" showIcon>
        <el-button size="small" @click="loadUsers">重试</el-button>
      </el-alert>

      <el-table v-loading="usersLoading" :data="users" class="usersTable" rowKey="id" size="small" emptyText="暂无本地用户">
        <el-table-column prop="userName" label="账号" minWidth="130" showOverflowTooltip />
        <el-table-column label="角色" width="116">
          <template #default="{ row }">
            <el-tag :type="row.role === 'admin' ? 'primary' : 'info'" size="small" effect="plain">
              {{ row.role === "admin" ? "管理员" : "普通用户" }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="90">
          <template #default="{ row }">
            <el-tag :type="row.disabled ? 'danger' : 'success'" size="small" effect="plain">
              {{ row.disabled ? "已禁用" : "正常" }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="最近登录" minWidth="150">
          <template #default="{ row }">
            <span>{{ formatTime(row.lastLoginAt) }}</span>
          </template>
        </el-table-column>
        <!-- @vue-generic {LocalManagedUser} -->
        <el-table-column label="操作" width="230" fixed="right">
          <template #default="{ row }">
            <div class="rowActions">
              <el-button
                size="small"
                text
                :disabled="row.id === localUser?.id || busyUserId === row.id"
                @click="toggleUserRole(row)">
                {{ row.role === "admin" ? "设为普通" : "设为管理员" }}
              </el-button>
              <el-button
                size="small"
                text
                :type="row.disabled ? 'success' : 'warning'"
                :disabled="row.id === localUser?.id || busyUserId === row.id"
                @click="toggleUserDisabled(row)">
                {{ row.disabled ? "启用" : "禁用" }}
              </el-button>
              <el-button
                size="small"
                text
                :disabled="row.id === localUser?.id || busyUserId === row.id"
                @click="openResetDialog(row)">
                改密
              </el-button>
              <el-popconfirm
                v-if="row.id !== localUser?.id"
                :title="`确定删除账号“${row.userName}”吗？`"
                confirmButtonText="删除"
                cancelButtonText="取消"
                confirmButtonType="danger"
                @confirm="deleteUser(row)">
                <template #reference>
                  <el-button size="small" text type="danger" :disabled="busyUserId === row.id">删除</el-button>
                </template>
              </el-popconfirm>
            </div>
          </template>
        </el-table-column>
      </el-table>
    </el-card>

    <el-dialog v-model="createVisible" title="新建本地用户" width="min(420px, 92vw)" alignCenter appendToBody destroyOnClose>
      <el-form :model="createForm" labelPosition="top" :disabled="createSaving" @submit.prevent="submitCreateUser">
        <el-form-item label="账号名称" required>
          <el-input v-model="createForm.userName" placeholder="请输入账号名称" maxlength="64" />
        </el-form-item>
        <el-form-item label="初始密码" required>
          <el-input v-model="createForm.password" type="password" showPassword placeholder="至少 8 位字符" maxlength="128" />
        </el-form-item>
        <el-form-item label="角色">
          <el-select v-model="createForm.role" style="width: 100%">
            <el-option label="普通用户" value="user" />
            <el-option label="管理员" value="admin" />
          </el-select>
        </el-form-item>
        <el-alert v-if="createError" class="sectionAlert" :title="createError" type="error" :closable="false" showIcon />
      </el-form>
      <template #footer>
        <el-button :disabled="createSaving" @click="createVisible = false">取消</el-button>
        <el-button type="primary" :loading="createSaving" @click="submitCreateUser">创建</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="resetVisible" :title="`重置密码：${resetTarget?.userName ?? ''}`" width="min(420px, 92vw)" alignCenter appendToBody destroyOnClose>
      <el-form :model="resetForm" labelPosition="top" :disabled="resetSaving" @submit.prevent="submitResetPassword">
        <el-form-item label="新密码" required>
          <el-input v-model="resetForm.password" type="password" showPassword placeholder="至少 8 位字符" maxlength="128" />
        </el-form-item>
        <el-form-item label="确认新密码" required>
          <el-input v-model="resetForm.confirmPassword" type="password" showPassword placeholder="请再次输入新密码" maxlength="128" />
        </el-form-item>
        <el-alert v-if="resetError" class="sectionAlert" :title="resetError" type="error" :closable="false" showIcon />
      </el-form>
      <template #footer>
        <el-button :disabled="resetSaving" @click="resetVisible = false">取消</el-button>
        <el-button type="primary" :loading="resetSaving" @click="submitResetPassword">确认重置</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { IconLogout, IconPlus } from "@tabler/icons-vue";
import { locale, translate } from "@toonflow/i18n/vue";
import http from "@/lib/http";
import {
  changeLocalPassword,
  localRegistrationEnabled,
  localUser,
  logoutLocal,
  type LocalAuthRole,
  type LocalManagedUser,
} from "@/stores/localAuth";

const props = defineProps<{ visible?: boolean }>();
const isAdmin = computed(() => localUser.value?.role === "admin");

const loggingOut = ref(false);
const passwordSaving = ref(false);
const passwordError = ref("");
const passwordForm = reactive({
  currentPassword: "",
  nextPassword: "",
  confirmPassword: "",
});

const users = ref<LocalManagedUser[]>([]);
const usersLoading = ref(false);
const usersError = ref("");
const busyUserId = ref("");
const settingsSaving = ref(false);
const registrationEnabled = ref(localRegistrationEnabled.value);
let usersController: AbortController | undefined;

const createVisible = ref(false);
const createSaving = ref(false);
const createError = ref("");
const createForm = reactive<{ userName: string; password: string; role: LocalAuthRole }>({
  userName: "",
  password: "",
  role: "user",
});

const resetVisible = ref(false);
const resetSaving = ref(false);
const resetError = ref("");
const resetTarget = ref<LocalManagedUser>();
const resetForm = reactive({
  password: "",
  confirmPassword: "",
});

watch(() => [props.visible, isAdmin.value], ([visible, admin]) => {
  if (visible !== false && admin) void loadUsers();
  else usersController?.abort();
}, { immediate: true });
onBeforeUnmount(() => usersController?.abort());

function formatTime(timestamp: number) {
  if (!timestamp) return "—";
  return new Intl.DateTimeFormat(locale.value, { dateStyle: "short", timeStyle: "short" }).format(timestamp);
}

async function handleLogout() {
  if (loggingOut.value) return;
  loggingOut.value = true;
  try {
    await logoutLocal();
    window.location.reload();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("退出登录失败"));
    loggingOut.value = false;
  }
}

async function submitPasswordChange() {
  if (passwordSaving.value) return;
  passwordError.value = "";
  if (passwordForm.currentPassword.length < 8 || passwordForm.currentPassword.length > 128) {
    passwordError.value = translate("请输入正确的当前密码");
    return;
  }
  if (passwordForm.nextPassword.length < 8 || passwordForm.nextPassword.length > 128) {
    passwordError.value = translate("新密码长度需为 8 至 128 位");
    return;
  }
  if (passwordForm.nextPassword === passwordForm.currentPassword) {
    passwordError.value = translate("新密码不能与当前密码相同");
    return;
  }
  if (passwordForm.nextPassword !== passwordForm.confirmPassword) {
    passwordError.value = translate("两次输入的新密码不一致");
    return;
  }
  passwordSaving.value = true;
  try {
    await changeLocalPassword(passwordForm.currentPassword, passwordForm.nextPassword);
    passwordForm.currentPassword = "";
    passwordForm.nextPassword = "";
    passwordForm.confirmPassword = "";
    ElMessage.success("密码已更新，其他设备会话已自动失效");
  } catch (error) {
    passwordError.value = error instanceof Error ? error.message : translate("修改密码失败");
  } finally {
    passwordSaving.value = false;
  }
}

async function loadUsers() {
  if (!isAdmin.value) return;
  usersController?.abort();
  const controller = new AbortController();
  usersController = controller;
  usersLoading.value = true;
  usersError.value = "";
  try {
    const result = await http<{ items: LocalManagedUser[]; registrationEnabled: boolean }>({
      method: "GET",
      url: "/api/auth/users/list",
      signal: controller.signal,
    });
    if (controller.signal.aborted) return;
    users.value = result.items;
    registrationEnabled.value = result.registrationEnabled;
    localRegistrationEnabled.value = result.registrationEnabled;
  } catch (error) {
    if (!controller.signal.aborted) {
      usersError.value = error instanceof Error ? error.message : translate("加载用户列表失败");
    }
  } finally {
    if (usersController === controller) usersLoading.value = false;
  }
}

async function toggleRegistration(enabled: boolean) {
  if (!isAdmin.value || settingsSaving.value) return;
  settingsSaving.value = true;
  try {
    const result = await http<{ registrationEnabled: boolean }>({
      method: "PUT",
      url: "/api/auth/settings",
      data: { registrationEnabled: enabled },
    });
    registrationEnabled.value = result.registrationEnabled;
    localRegistrationEnabled.value = result.registrationEnabled;
    ElMessage.success(result.registrationEnabled ? "已开启本地自主注册" : "已关闭本地自主注册");
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("更新注册设置失败"));
  } finally {
    settingsSaving.value = false;
  }
}

function openCreateDialog() {
  createForm.userName = "";
  createForm.password = "";
  createForm.role = "user";
  createError.value = "";
  createVisible.value = true;
}

async function submitCreateUser() {
  if (createSaving.value) return;
  createError.value = "";
  const userName = createForm.userName.trim();
  if (!userName || /[\s\u0000-\u001f\u007f]/.test(userName) || userName.length > 64) {
    createError.value = translate("请输入有效的账号名称（1-64 个非空白字符）");
    return;
  }
  if (createForm.password.length < 8 || createForm.password.length > 128) {
    createError.value = translate("初始密码长度需为 8 至 128 位");
    return;
  }
  createSaving.value = true;
  try {
    const created = await http<LocalManagedUser>({
      method: "POST",
      url: "/api/auth/users/create",
      data: { userName, password: createForm.password, role: createForm.role },
    });
    users.value = [...users.value, created];
    createVisible.value = false;
    ElMessage.success("本地用户已创建");
  } catch (error) {
    createError.value = error instanceof Error ? error.message : translate("创建用户失败");
  } finally {
    createSaving.value = false;
  }
}

async function toggleUserDisabled(target: LocalManagedUser) {
  if (busyUserId.value) return;
  busyUserId.value = target.id;
  try {
    const updated = await http<LocalManagedUser>({
      method: "POST",
      url: "/api/auth/users/update",
      data: { id: target.id, disabled: !target.disabled },
    });
    users.value = users.value.map(item => item.id === updated.id ? updated : item);
    ElMessage.success(updated.disabled ? "已禁用该账号" : "已启用该账号");
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("更新账号状态失败"));
  } finally {
    busyUserId.value = "";
  }
}

async function toggleUserRole(target: LocalManagedUser) {
  if (busyUserId.value) return;
  busyUserId.value = target.id;
  const nextRole: LocalAuthRole = target.role === "admin" ? "user" : "admin";
  try {
    const updated = await http<LocalManagedUser>({
      method: "POST",
      url: "/api/auth/users/update",
      data: { id: target.id, role: nextRole },
    });
    users.value = users.value.map(item => item.id === updated.id ? updated : item);
    ElMessage.success("角色已更新");
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("更新角色失败"));
  } finally {
    busyUserId.value = "";
  }
}

function openResetDialog(target: LocalManagedUser) {
  resetTarget.value = target;
  resetForm.password = "";
  resetForm.confirmPassword = "";
  resetError.value = "";
  resetVisible.value = true;
}

async function submitResetPassword() {
  if (resetSaving.value || !resetTarget.value) return;
  resetError.value = "";
  if (resetForm.password.length < 8 || resetForm.password.length > 128) {
    resetError.value = translate("新密码长度需为 8 至 128 位");
    return;
  }
  if (resetForm.password !== resetForm.confirmPassword) {
    resetError.value = translate("两次输入的密码不一致");
    return;
  }
  resetSaving.value = true;
  try {
    await http<{ updated: boolean }>({
      method: "POST",
      url: "/api/auth/users/resetPassword",
      data: { id: resetTarget.value.id, password: resetForm.password },
    });
    resetVisible.value = false;
    ElMessage.success("密码已重置，该账号原有会话已失效");
  } catch (error) {
    resetError.value = error instanceof Error ? error.message : translate("重置密码失败");
  } finally {
    resetSaving.value = false;
  }
}

async function deleteUser(target: LocalManagedUser) {
  if (busyUserId.value) return;
  busyUserId.value = target.id;
  try {
    await http<{ removed: boolean }>({
      method: "POST",
      url: "/api/auth/users/remove",
      data: { id: target.id },
    });
    users.value = users.value.filter(item => item.id !== target.id);
    ElMessage.success("账号已删除");
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("删除账号失败"));
  } finally {
    busyUserId.value = "";
  }
}
</script>

<style lang="scss" scoped>
.localAccount {
  display: flex;
  flex-direction: column;
  gap: 16px;

  .accountCard {
    border-radius: var(--ui-radius);

    .cardTitle {
      font-size: 14px;
      font-weight: 600;
      color: var(--el-text-color-primary);
    }

    .profileHeader {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 12px;

      .profileMeta {
        min-width: 0;

        .profileNameRow {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 8px;

          .profileName {
            font-size: 16px;
            font-weight: 600;
            color: var(--el-text-color-primary);
          }
        }

        .profileHint {
          margin: 6px 0 0;
          color: var(--el-text-color-secondary);
          font-size: 12px;
          line-height: 1.6;
        }
      }
    }

    .passwordForm {
      .passwordGrid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 0 16px;

        @media (max-width: 560px) {
          grid-template-columns: 1fr;
        }
      }
    }

    .adminHeader {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 12px;

      .adminActions {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 12px;

        .registrationToggle {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          color: var(--el-text-color-regular);
          font-size: 13px;
        }
      }
    }

    .usersTable {
      width: 100%;
    }

    .rowActions {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 2px;

      .el-button {
        margin-left: 0;
        padding: 4px 6px;
      }
    }
  }

  .sectionAlert {
    margin-bottom: 14px;
  }
}
</style>
