<script setup lang="ts">
/* 应用根：只留一个路由出口。页面在 views/，外壳在 layouts/。
 * Element Plus 全量引入（main.ts），中文语言包在这里统一配置。 */
import zhCn from 'element-plus/es/locale/lang/zh-cn';
</script>

<template>
  <el-config-provider :locale="zhCn">
    <router-view />
  </el-config-provider>
</template>
