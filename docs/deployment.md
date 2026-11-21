# 部署与升级

正式部署沿用单容器：PostgreSQL 17、FastAPI静态网页服务、每日清理进程由 supervisord 管理。Dockerfile为 `docker/Dockerfile`；镜像发布流程支持 amd64/arm64，软件更新协议号保持1。

新安装：复制 `.env.example`，设置唯一的初始管理员密码和备份口令，核对挂载目录与端口，然后运行 `bash docker/scripts/manage.sh install`。完整环境参数以示例文件和脚本帮助为准。首次用户名为admin。

`DATA_DIR` 持久化数据库、文件、密钥、备份与更新状态。开发默认SQLite；指定 `DATABASE_URL` 使用PostgreSQL。公网模式需要显式可信主机、HTTPS、安全Cookie及可信代理，启动前会自检。

## 从3.8升级

4.0是新的业务基线。旧数据库识别后先创建加密备份，再将SQLite库及文件移到 `DATA_DIR/old-<时间>/`；PostgreSQL对象移入 `old_<时间>` 架构，上传文件同样留底。新建21张表，复制账号的用户名、姓名、密码哈希、启用状态和管理员身份，其他角色统一为员工。新系统写入默认模板，项目为空。

迁移后的账号仍以原密码登录，不需要二次验证。浏览器首次打开4.0时注销本应用旧Service Worker并清除旧缓存；4.0没有离线队列。

升级是单向的：切换旧镜像不能读取4.0业务数据。回退必须停止服务，并用升级前备份恢复旧库、文件及匹配的3.8镜像。新旧数据不能合并。

每次升级后检查 `/health`、账号登录、空项目状态、模板、上传下载和备份。生产发布与推送镜像属于单独的发布步骤；本分支本地运行不等于生产环境已升级。

RAR 目录预览通过系统的 `bsdtar` 读取。Docker 镜像安装 `libarchive-tools`，直接运行后端时应将 `bsdtar` 放在服务的 PATH 中。

## 开发和回归

本地启动步骤见 [README](../README.md)。双库回归使用专用测试数据库，`TEST_DATABASE_URL`的数据库名称必须以 `xingxu_v4_test` 开头。数据库测试会清空所有业务表，不能使用真实数据地址。

## 未发布预览库的事务配置升级

已在 4.0 基线的 SQLite 和 PostgreSQL 库启动新版时会自动补上缺少的项目状态、金额、人员、预计验收时间和签证记录栏。新增的金额与日期默认为未填写，人员名单和签证记录默认为空列表。出国项目可在项目右上角「更多 → 签证情况」开始登记。

已使用 `i0c0000000001` 的旧 v4 SQLite 预览库，需要在停止服务后运行 `backend/.venv/bin/python backend/scripts/upgrade_template_transactions.py --database <数据库绝对路径>`。脚本先使用 SQLite backup 创建副本，再增加事务配置和模板文件库字段、将旧模板整理为分类与事务；保留原行标识及已有项目记录。重复执行不会重复生成配置。脚本仅用于这份未发布基线的 SQLite 库，不替代 PostgreSQL 生产迁移。

进退场功能的已有 SQLite 预览库升级使用 `backend/.venv/bin/python backend/scripts/upgrade_site_visits.py --database <数据库绝对路径>`，同样需要先停止服务。脚本先备份，再补充进场批次、事务和点检表；保留现有业务记录及迁移版本，可重复执行。新安装直接使用完整基线。

## 代理入口的非默认端口

浏览器从 `https://example.com:8773` 访问时，反向代理必须逐跳保留包含端口的原始 Host。Nginx 的 `$host` 会省略端口，转发应使用 `$http_host`，并由受信任的代理传递正确的 `X-Forwarded-Proto`；否则应用会把正常登录判为跨站请求。

若前一跳已丢失端口，可在专用入口按明确配置的域名恢复其固定外部端口，其他 Host 保持原样；增加入口端口时同步调整。不要根据请求 Origin 生成 Host，也不要为解决此问题关闭来源校验。验证应覆盖真实外部地址的正常登录、其他网站来源和同域错误端口的拒绝，以及本地直连仍然可用。
