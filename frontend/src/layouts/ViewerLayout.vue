<!-- 查看器外壳：三段布局（菜单栏 / 工作区 / 对话框）。
     页面只往插槽里放内容，框架尺寸与背景色集中在这里，换布局不用动页面。
     消息提示走 Element Plus 的 ElNotification，不再在布局里画 toast。 -->
<template>
  <div class="viewer-layout">
    <slot name="titlebar" />

    <main class="layout-workspace">
      <slot />
    </main>
  </div>
</template>

<style scoped>
.viewer-layout {
  display: flex; flex-direction: column; height: 100vh;
  background: var(--el-bg-color); color: var(--el-text-color-primary);
}
.layout-workspace { flex: 1; min-height: 0; position: relative; }
</style>
