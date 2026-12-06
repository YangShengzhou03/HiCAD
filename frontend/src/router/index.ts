/* 视图路由表：查看器为主页面，/api 是独立于查看器的接口调试页，/about 是关于页。
 * hash 模式：宿主按文件静态托管（dist/ui、nginx 的 html/ui），没有 SPA 回退，
 * history 模式的深链接刷新会 404；hash 在根路径下不显示，URL 依旧是干净的 /。 */
import { createRouter, createWebHashHistory } from 'vue-router';
import ViewerView from '../views/ViewerView.vue';
import ApiView from '../views/ApiView.vue';
import AboutView from '../views/AboutView.vue';

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'viewer', component: ViewerView },
    { path: '/api', name: 'api', component: ApiView },
    { path: '/about', name: 'about', component: AboutView }
  ]
});
