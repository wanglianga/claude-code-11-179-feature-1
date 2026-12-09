# 街区派送网页（题目 179）一键启动镜像。
# 服务端仅使用 Python 3.12 标准库（http.server + 领域逻辑），无需 pip 安装依赖；
# 前端为 dist/ 下的原生 ES Module 静态页面 + 三个地图分区 JSON。
FROM python:3.12-slim

WORKDIR /app

# 先拷贝服务端与领域逻辑、复现入口
COPY server.py domain.py lab.py /app/
# 再拷贝前端构建产物（index.html / app.js / map-*.json）
COPY dist /app/dist

EXPOSE 8080

# 容器级健康检查：命中 /healthz 即就绪
HEALTHCHECK --interval=10s --timeout=3s --start-period=2s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8080/healthz', timeout=2).status == 200 else 1)"

# 0.0.0.0 以便端口映射；dist 为容器内绝对路径
CMD ["python", "server.py", "--host", "0.0.0.0", "--port", "8080", "--dist", "/app/dist"]
