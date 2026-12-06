# HiCAD 前端镜像：构建 Vue UI，用 nginx 以 80 端口对外提供
# 构建上下文是仓库根目录（前端要读 backend/src/shared）：
#   docker build -t hicad-ui -f frontend/Dockerfile .
# 运行（API 代理目标通过环境变量注入，默认指向宿主机上的 HiCAD 服务）：
#   docker run -p 80:80 -e HICAD_BACKEND=host.docker.internal:4620 hicad-ui
# 构建需要 Node 22.12+（Vite 8 / Pinia 4 的最低版本）
FROM node:22-alpine AS build
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./frontend/
RUN cd frontend && npm ci
COPY backend/src/shared ./backend/src/shared
COPY frontend ./frontend
RUN cd frontend && npx vue-tsc --noEmit && npx vite build --outDir /out/ui

FROM nginx:alpine
ENV HICAD_BACKEND=host.docker.internal:8081
COPY --from=build /out/ui /usr/share/nginx/html/uiCOPY frontend/nginx.default.conf.template /etc/nginx/templates/default.conf.template
EXPOSE 80
