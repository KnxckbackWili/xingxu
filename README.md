# 行序 · 项目工作台 4.0

给 AGV 实施团队使用的共享项目记录本。打开首页就能看到每个项目的车辆、工作、问题、资料、物品还差哪些；进入项目后直接点格子修改。

4.0 在 `v4` 分支重建。登录只使用用户名和密码，无二次验证。业务从空库开始，升级保留账号，旧数据库和文件另存留底。

## 本地开发

后端使用 Python 3.12，前端使用 Node.js 22 及 npm。

```sh
cd backend
uv venv --python 3.12 .venv
uv pip install --python .venv/bin/python -r requirements-dev.txt
DATA_DIR=/tmp/xingxu-local INITIAL_ADMIN_PASSWORD='请替换为至少12位的初始密码' CORS_ORIGINS=http://localhost:5173 .venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

另一个终端运行：

```sh
cd frontend
npm ci
npm run dev
```

打开终端显示的地址，用户名 `admin`，密码为启动时设置的值。后续启动已有数据库时无需再次指定初始密码。

## 文档与检查

[总览](docs/index.md) · [数据表](docs/data-model.md) · [接口](docs/api.md) · [多人编辑](docs/collaboration.md) · [部署](docs/deployment.md) · [备份与更新](docs/backups-updates.md)

```sh
cd backend
.venv/bin/python -m pytest tests
cd ../frontend
npm test
npm run build
```

PostgreSQL 回归通过 `TEST_DATABASE_URL` 指向一个专用的 `xingxu_v4_test*` 数据库；测试会清空该库的表。详细开发约定见 [CLAUDE.md](CLAUDE.md)。

[MIT](LICENSE)。
