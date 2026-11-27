# AGV海外项目管理 4.0

给 AGV 实施团队使用的共享项目记录本。打开首页就能看到每个项目的车辆、工作、问题、资料、物品还差哪些；进入项目后直接点格子修改。

4.0 在 `v4` 分支重建。登录只使用用户名和密码，无二次验证。业务从空库开始，升级保留账号，旧数据库和文件另存留底。

## Windows 桌面客户端

登录页和工作台均提供下载入口。也可以直接下载[中文安装程序](https://xingxu-v4.arrowwood.top:8773/downloads/windows/setup.exe)或[免安装 ZIP](https://xingxu-v4.arrowwood.top:8773/downloads/windows/portable.zip)。

Windows 10/11 x64 用户可以运行中文安装程序，也可以将便携 ZIP 完整解压后打开「AGV海外项目管理.exe」。客户端连接正式站，使用现有团队账号登录。需要 .NET Framework 4.8 和 Microsoft Edge WebView2 Evergreen 运行时，缺少 WebView2 时客户端会提示打开微软下载页。

在仓库根目录使用 Python 3、Pillow、带 Roslyn `csc` 的 Mono 和 NSIS 3 构建 Windows 包。

```sh
out="../deliveries/AGV海外项目管理桌面客户端-4.0.1"
python3 desktop/windows/build.py "$out/AGV海外项目管理-Windows-x64.zip"
desktop/windows/build-installer.sh "$out/AGV海外项目管理-Windows-x64.zip" "$out/AGV海外项目管理-Windows-x64-安装程序.exe"
install -m 644 "$out/AGV海外项目管理-Windows-x64-安装程序.exe" frontend/public/downloads/windows/setup.exe
install -m 644 "$out/AGV海外项目管理-Windows-x64.zip" frontend/public/downloads/windows/portable.zip
```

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
