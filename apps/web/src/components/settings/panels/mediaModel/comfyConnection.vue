<template>
  <el-card class="comfyConnection" shadow="never">
    <el-form labelPosition="top" @submit.prevent="connect">
      <el-form-item label="ComfyUI">
        <el-input v-model="url" placeholder="http://127.0.0.1:8188" clearable :disabled="busy" />
      </el-form-item>
      <el-collapse v-model="advanced">
        <el-collapse-item title="连接设置" name="connection">
          <el-form-item label="Comfy-User"><el-input v-model="user" :disabled="busy" /></el-form-item>
          <el-form-item label="Bearer Token"><el-input v-model="apiKey" type="password" showPassword :disabled="busy" /></el-form-item>
        </el-collapse-item>
      </el-collapse>
      <el-space class="actions">
        <el-button type="primary" nativeType="submit" :loading="busy" :disabled="!url.trim()">连接并发现工作流</el-button>
        <el-button v-if="savedUrl" :disabled="busy" @click="disconnect">断开连接</el-button>
      </el-space>
    </el-form>
    <el-alert v-if="error" type="error" :title="error" :closable="false" showIcon />
    <ul v-if="workflows.length">
      <li v-for="item in workflows" :key="item.path">
        {{ item.path }} <el-text size="small" :type="item.error ? 'warning' : 'info'">{{ [item.types.join(' / '), item.error].filter(Boolean).join(' · ') }}</el-text>
      </li>
    </ul>
    <el-text v-else-if="loaded && !error" type="info">此后端尚未保存工作流</el-text>
  </el-card>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { invalidateNodeModels } from "@toonflow/nodes-scaffold/nodeAi";
import { saveSettings, settings } from "@/stores/settings";
import http from "@/lib/http";

type Connection = { url: string; user?: string; apiKey?: string };
type Workflow = { path: string; types: string[]; error?: string };
const initial = settings.value.comfyUi as Connection | undefined;
const savedUrl = computed(() => (settings.value.comfyUi as Connection | undefined)?.url);
const url = ref(initial?.url ?? "");
const user = ref(initial?.user ?? "");
const apiKey = ref(initial?.apiKey ?? "");
const advanced = ref<string[]>([]);
const workflows = ref<Workflow[]>([]);
const busy = ref(false);
const loaded = ref(false);
const error = ref("");

async function discover(save: boolean) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  const connection = { url: url.value.trim(), user: user.value.trim(), apiKey: apiKey.value.trim() };
  try {
    const entries = await http<Workflow[]>({ method: "POST", url: "/api/providers/media/comfyWorkflows", data: connection,
      timeout: 120000 });
    if (save) await saveSettings(() => ({ comfyUi: connection }));
    workflows.value = entries;
    loaded.value = true;
    invalidateNodeModels("media");
  } catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause); }
  finally { busy.value = false; }
}

function connect() { return discover(true); }
async function disconnect() {
  busy.value = true;
  try {
    await saveSettings(() => ({ comfyUi: null }));
    url.value = user.value = apiKey.value = error.value = "";
    workflows.value = [];
    loaded.value = false;
    invalidateNodeModels("media");
  } catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause); }
  finally { busy.value = false; }
}
function refreshSavedConnection() {
  const saved = settings.value.comfyUi as Connection | undefined;
  if (saved?.url && saved.url === url.value && (saved.user ?? "") === user.value && (saved.apiKey ?? "") === apiKey.value) void discover(false);
}
onMounted(() => {
  refreshSavedConnection();
  window.addEventListener("focus", refreshSavedConnection);
});
onUnmounted(() => window.removeEventListener("focus", refreshSavedConnection));
</script>

<style scoped lang="scss">
.comfyConnection {
  .actions { margin: 12px 0; }
  ul { padding-inline-start: 20px; overflow-wrap: anywhere; }
}
</style>
