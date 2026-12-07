# 对外只暴露 80 端口，访问地址就是 http://<服务器IP>。
#Base Image
FROM node:22-slim AS build
MAINTAINER yangshengzhou  yangshengzhou@hikvision.com.cn
WORKDIR /app

# 依赖层：package*.json 单独先拷，改源码不会让 npm ci 重跑。
COPY package.json ./
COPY backend/package.json backend/package-lock.json ./backend/
COPY frontend/package.json frontend/package-lock.json ./frontend/
RUN cd backend && npm ci && cd ../frontend && npm ci

# 源码层：前端构建时经 @shared 别名读 backend/src/shared。
COPY backend/src ./backend/src
COPY backend/tsconfig.json ./backend/
COPY frontend ./frontend
RUN cd backend && npm run build \
 && cd ../frontend && npm run build

# 运行阶段：服务端代码已由 tsc 编译进 dist，这里只需要 production 依赖。
# TypeScript 7 是平台化包、只在 devDependencies 里，--omit=dev 后不会进运行镜像。
FROM node:22-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production

# 服务端运行时依赖（@mlightcad/* / pdfkit / 7zip-bin / node-unrar-js / iconv-lite ...）。
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/backend/dist ./dist
COPY backend/public ./public
# backend/fonts/ 不进 git，所以构建上下文里必须有它；缺 simfang.ttf 时在这里直接失败，
COPY backend/fonts ./fonts
RUN test -f fonts/simfang.ttf \
 || (echo "缺 backend/fonts/simfang.ttf：PDF 中文字体必需，请先放进 backend/fonts/ 再构建" && exit 1)

# 运行期可写目录：feedback/（截图反馈存档）。public/files 挂卷时由 Docker 覆盖，先建好空目录。
RUN mkdir -p feedback public/files && chown -R node:node /app/feedback /app/public

# 非 root 运行（node 镜像自带的 node 用户）。
# Docker Engine 20.10+ 默认允许容器内非 root 绑定 80 这类特权端口；更老的 Docker 若报
# EACCES，用 docker run 追加 --sysctl net.ipv4.ip_unprivileged_port_start=80 即可。
USER node

EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:80/api/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

CMD ["node", "dist/server/server.js", "--port", "80", "--host", "0.0.0.0"]
