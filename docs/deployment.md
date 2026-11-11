# 部署与升级

正式部署沿用单容器：PostgreSQL 17、FastAPI静态网页服务、每日清理进程由 supervisord 管理。Dockerfile为 `docker/Dockerfile`；镜像发布流程支持 amd64/arm64，软件更新协议号保持1。

新安装：复制 `.env.example`，设置唯一的初始管理员密码和备份口令，核对挂载目录与端口，然后运行 `bash docker/scripts/manage.sh install`。完整环境参数以示例文件和脚本帮助为准。首次用户名为admin。

`DATA_DIR` 持久化数据库、文件、密钥、备份与更新状态。开发默认SQLite；指定 `DATABASE_URL` 使用PostgreSQL。公网模式需要显式可信主机、HTTPS、安全Cookie及可信代理，启动前会自检。

## 从3.8升级

4.0是新的业务基线。旧数据库识别后先创建加密备份，再将SQLite库及文件移到 `DATA_DIR/old-<时间>/`；PostgreSQL对象移入 `old_<时间>` 架构，上传文件同样留底。新建18张表，复制账号的用户名、姓名、密码哈希、启用状态和管理员身份，其他角色统一为员工。新系统写入默认模板，项目为空。

迁移后的账号仍以原密码登录，不需要二次验证。浏览器首次打开4.0时注销本应用旧Service Worker并清除旧缓存；4.0没有离线队列。

升级是单向的：切换旧镜像不能读取4.0业务数据。回退必须停止服务，并用升级前备份恢复旧库、文件及匹配的3.8镜像。新旧数据不能合并。

每次升级后检查 `/health`、账号登录、空项目状态、模板、上传下载和备份。生产发布与推送镜像属于单独的发布步骤；本分支本地运行不等于生产环境已升级。

## 开发和回归

本地启动步骤见 [README](../README.md)。双库回归使用专用测试数据库，`TEST_DATABASE_URL`的数据库名称必须以 `xingxu_v4_test` 开头。数据库测试会清空所有业务表，不能使用真实数据地址。

## 未发布预览库的事务配置升级

已使用 `i0c0000000001` 的旧 v4 SQLite 预览库，需要在停止服务后运行 `backend/.venv/bin/python backend/scripts/upgrade_template_transactions.py --database <数据库绝对路径>`。脚本先使用 SQLite backup 创建副本，再增加事务配置和模板文件库字段、将旧模板整理为分类与事务；保留原行标识及已有项目记录。重复执行不会重复生成配置。脚本仅用于这份未发布基线的 SQLite 库，不替代 PostgreSQL 生产迁移。
