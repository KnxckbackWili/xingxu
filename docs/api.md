# 接口、文件和 Excel

接口统一在 `/api` 下，启用的账号可以操作所有项目内容；账号、系统设置与整个项目的删除恢复限管理员。登录使用 HttpOnly Cookie，浏览器写请求将 `agvpm_csrf` Cookie 的值放入 `X-CSRF-Token`。接口结构以运行实例 `/openapi.json` 为准。

|入口|用途|
|---|---|
|`POST /auth/login`、`POST /auth/refresh`、`POST /auth/logout`|用户名密码登录、续期、退出，无二次验证|
|`GET /auth/me`、`PUT /auth/password`|当前账号与修改自己的密码|
|`GET /overview`|全部项目的五类缺口和明细，支持ETag/304|
|`POST /projects`|名称、合同号、客户、可选模板和初始台数；optional_row_ids 可选择可选事项|
|`GET/PATCH/DELETE /projects/{id}`|项目快照、单元格更新和管理员软删除|
|`POST /projects/{id}/restore`|管理员恢复30天内的项目|
|`POST /projects/{id}/{kind}`|客户端UUID加业务字段，新增一条记录|
|`PATCH/DELETE /projects/{id}/{kind}/{rid}`|按原值修改或软删除|
|`POST …/{rid}/restore`、`PUT …/{kind}/order`|30天内恢复、按UUID列表排序|
|`PUT /projects/{id}/vehicles/{vid}/steps/{sid}`|`{done: true/false}`设定环节|
|`PUT /projects/{id}/steps/{sid}/all`|整列设定环节|
|`GET/POST /templates`、`GET/PATCH/DELETE /templates/{id}`|模板及统一事项树|
|`POST /templates/{id}/copy`、`…/rows`|复制模板、编辑模板行|
|`GET/POST /vehicle-types`、`PATCH/DELETE /vehicle-types/{id}`|车型名称、备注、启用状态|
|`GET /history?project_id=&user_id=&before=`|倒序操作记录，每次最多100条|
|`GET /people`|操作记录筛选使用的人员名称|
|`/users`、`/trash/projects`、`/system/backups`、`/system/updates`|管理员设置|
|`GET /health`|无需登录的健康检查|

记录 `kind` 为 `steps`、`vehicles`、`vehicle-records`、`work`、`issues`、`documents`、`items`。新增UUID用于重试去重；修改格式、409选择、同步规则见 [多人编辑](collaboration.md)。未知字段、错误归属和无效输入均被拒绝。操作记录没有修改或删除接口。

## 文件

`POST /projects/{id}/files` 接收 multipart `file`、`owner_kind`（document/issue/other）、`owner_id`。其他文件不传 owner_id。关联资料或问题必须存在且属于这个项目。

默认单个文件200MB，`MAX_UPLOAD_MB` 可设置正整数上限。按块写入磁盘，失败清除未提交原件；磁盘使用UUID，不使用客户端路径。活动网页和可执行文件被拒绝，图片类型按实际文件头判断。

`GET /files/{id}` 默认以附件下载；`?preview=1` 仅允许图片和PDF内联预览。`DELETE /files/{id}` 软删除，`POST /files/{id}/restore` 在30天内恢复。已删除父资料、问题或项目的文件不能直接下载。

## 普通 Excel

`GET /projects/{id}/export.xlsx` 导出六张表：车辆、车辆记录、工作、问题、资料、物品。`?kind=vehicles|vehicle-records|work|issues|documents|items` 导出单页签；车辆额外包含每个环节的完成状态、操作者和时间。资料表导出文件名，原始文件仍通过下载接口取得。

车辆、工作、资料和物品支持 `POST /projects/{id}/import/{kind}?preview=1`，multipart上传.xlsx。预览返回新增、更新、错误行、未知车型、数据样例和修订号。确认后重传同一文件，使用 `preview=0&expected_rev=<修订号>`；项目已经变化时要求重新预览。任何错误行使整批拒绝，成功时同一事务保存。可选 `add_models=true` 将未知车型加入车型库。

普通导入按车辆编号或清单名称匹配，工作使用阶段和名称联合匹配。表头按中文名称或字段名识别；更新只涉及文件出现的栏目。Excel限制10MB、每张表5000行及解压大小。公式单元格拒绝导入，导出所有单元格显式设为文本，防止用户内容成为公式。

## 生命周期表

`GET /projects/{id}/lifecycle.xlsx` 保留12列：序号、项目名称、项目合同号、型号、配置号、车辆编号、调车时间记录、车号、分类、变更内容、记录人、记录时间。日期如 `2026.5.23`，没有记录的车辆仍导出一行。

`POST /projects/{id}/import/lifecycle` 同样先预览后确认。以车辆编号匹配，已有车仅补充空栏目；以“车辆、分类、内容、记录时间”去重，重复的车辆记录跳过。输入的项目名称和合同号不修改当前项目。

模板使用 `GET /templates/{id}/export.xlsx` 导出「事项内容」主表（含父编号、顺序、检查点和资料要求），导入保留层级，并兼容旧「章节内容」与原四张清单；`POST /templates/import?preview=1` 预览，`preview=0` 新建独立模板，可选表单 `name` 指定模板名。

## 事项模板与物品流转

模板行支持 `parent_id`、`kind=chapter/work/document/step/item`、`stage`、`name`、`note`、`optional`、`per_vehicle`、`checks`、`files` 及物品字段。`number` 为返回时计算的层级编号；同父行排序决定编号。任何类型均可成为上级事项，父级须有效且属于同一模板，禁止移入自身或后代。旧 `chapter` 仅作为分组兼容。检查点保存名称、说明、必需/安全；资料保存名称、编号、模板编号、必交、项目/每车范围和说明。数组修改同样使用 `from/to` 并进行冲突校验。

`GET/POST /projects/{pid}/items/{item_id}/movements` 查看或登记物品流转。`movement_type` 为 receive/borrow/return/issue/transfer/consume/return_owner/adjust；普通流转填 `quantity`，盘点填 `quantity_after` 和原因。借出/领用/退还必须填写 `handler`、`to_location`；归还另填 `loan_id`。`occurred_on` 为发生日期，`from_location`、`note` 为来源与说明。客户端 UUID 保证重试去重，同编号不同内容被拒绝。

项目快照增加 `item_movements`，借出流水含 `returned_quantity` 和 `outstanding_quantity`。`GET /projects/{pid}/item-movements/export.xlsx` 导出完整流转台账。库存不允许直接编辑，也不随需求数量或到货勾选变化；转移须覆盖全部现场库存，部分放到其他位置应另建台账。

新建 `document` 资料清单时若未提供文件要求，会保存一份同名资料。`PATCH files=[]` 会拒绝并提示至少保留一份；旧数据中的空数组仍按原值读取并兼容生成同名资料。整项编辑可以一次提交多个字段，任何一项原值冲突都不会部分写入。

移动上级或重命名时，清理子树中复制自原父项的冗余 `stage` 并记录审计；不同的自定义阶段保留。空阶段沿父项继承，有子项的根事项可用名称作为默认分组。
