# 行序 · 项目工作台 4.0

给 AGV 实施团队使用的共享项目记录本。打开首页就能看到每个项目的车辆、工作、问题、资料、物品还差哪些；进入项目后直接点格子修改。

4.0 在 `v4` 分支重建。登录只使用用户名和密码，无二次验证。业务从空库开始，升级保留账号，旧数据库和文件另存留底。

## 桌面客户端

macOS 和 Windows 客户端都连接行序正式站，使用团队账号登录。网页更新后，下次打开或刷新客户端即可使用新版业务界面。

- **macOS** 打开 DMG，把「行序」拖入「应用程序」。通用版兼容 Apple 芯片和 Intel，系统 WebKit 需支持 Safari 16.4 或更新版本。
- **Windows 10/11 x64** 运行中文安装程序，或将便携 ZIP 完整解压后打开「行序.exe」。需要 .NET Framework 4.8 和 Microsoft Edge WebView2 Evergreen 运行时，缺少 WebView2 时客户端会提示打开微软下载页。

以下命令在仓库根目录运行。Mac 构建使用 Xcode 命令行工具。Windows 包可以在 Mac 上使用 Python 3、Pillow、Mono 和 NSIS 3 构建。

```sh
out="../deliveries/行序桌面客户端-4.0.0"
desktop/macos/build.sh "$out"
python3 desktop/windows/build.py "$out/行序-Windows-x64.zip"
desktop/windows/build-installer.sh "$out/行序-Windows-x64.zip" "$out/行序-Windows-x64-安装程序.exe"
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
