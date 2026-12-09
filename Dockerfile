# 门牌分拆双件澄清页（题目 179-1）一键启动镜像。
# 服务端仅用 Python 3.12 标准库（http.server 静态托管），无 pip 依赖；
# 镜像内从 src/ 执行 build.py 重建 dist/，保证成品可由源码复现。
FROM python:3.12-slim

WORKDIR /app

# 先拷贝构建脚本与源码，在镜像内重建 dist（含 manifest.json）
COPY build.py ./
COPY src ./src
RUN python build.py

# 再拷贝静态服务器与复现入口
COPY server.py lab.py ./

EXPOSE 8080

HEALTHCHECK --interval=10s --timeout=3s --start-period=2s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8080/healthz', timeout=2).status == 200 else 1)"

# 0.0.0.0 以便端口映射；dist 为容器内绝对路径
CMD ["python", "server.py", "--host", "0.0.0.0", "--port", "8080", "--dist", "/app/dist"]
