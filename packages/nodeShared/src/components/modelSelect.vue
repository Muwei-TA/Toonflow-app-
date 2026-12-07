<template>
  <el-select v-bind="$attrs">
    <template v-for="(_, slotName) in $slots" #[slotName]="slotProps">
      <slot :name="slotName" v-bind="slotProps ?? {}" />
    </template>
  </el-select>
</template>

<script setup lang="ts">
import { ElSelect } from "element-plus";

defineOptions({ inheritAttrs: false });
defineProps<{ empty?: boolean }>();
defineSlots<InstanceType<typeof ElSelect>["$slots"]>();
</script>
