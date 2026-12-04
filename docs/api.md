# 接口、文件和 Excel

接口统一在 `/api` 下，启用的账号可以操作所有项目内容，包括删除项目、查看项目回收站和恢复30天内的项目；账号与系统设置限管理员。登录使用 HttpOnly Cookie，浏览器写请求将 `agvpm_csrf` Cookie 的值放入 `X-CSRF-Token`。接口结构以运行实例 `/openapi.json` 为准。

|入口|用途|
|---|---|
|`POST /auth/login`、`POST /auth/refresh`、`POST /auth/logout`|用户名密码登录、续期、退出，无二次验证|
|`GET /auth/me`、`PUT /auth/password`|当前账号与修改自己的密码|
|`GET /overview`|项目状态 `status_label`、金额 `amount_fen`、项目人员 `personnel`、备注、五类缺口和明细、逐车环节数及最近批次的现场状态，支持 ETag/304|
|`POST /projects`|名称、合同号、客户、可选项目金额、人员、模板和初始台数；optional_row_ids 可选择可选事务|
|`GET/PATCH/DELETE /projects/{id}`|项目快照、单元格更新和已登录成员软删除|
|`POST /projects/{id}/restore`|已登录成员恢复30天内的项目|
|`POST /projects/{id}/{kind}`|客户端UUID加业务字段，新增一条记录|
|`PATCH/DELETE /projects/{id}/{kind}/{rid}`|按原值修改或软删除|
|`POST …/{rid}/restore`、`PUT …/{kind}/order`|30天内恢复、按UUID列表排序|
|`PUT /projects/{id}/vehicles/{vid}/steps/{sid}`|`{done: true/false}`设定环节|
|`PUT /projects/{id}/vehicles/batch-model`|统一设置选中车辆的车型，请求传入 `model` 和 `vehicles: [{id, from}]`，返回实际变更的台数 `affected` 及项目修订号 `rev`|
|`POST /projects/{id}/items/batch-delete`|批量软删除选中的物品，请求传入 `items: [{id, updated_at}]`，返回实际删除数 `affected` 和项目修订号 `rev`|
|`PUT /projects/{id}/steps/{sid}/all`|整列设定环节|
|`GET/POST /templates`、`GET/PATCH/DELETE /templates/{id}`|模板、分类与事务|
|`POST /templates/{id}/copy`、`…/rows`|复制模板、编辑模板行|
|`GET/POST /vehicle-types`、`PATCH/DELETE /vehicle-types/{id}`|车型名称、备注、启用状态|
|`GET /history?project_id=&user_id=&before=`|倒序操作记录，每次最多100条|
|`GET /people`|操作记录筛选使用的人员名称|
|`GET /trash/projects`|已登录成员查看30天内的已删除项目|
|`/users`、`/system/backups`、`/system/updates`|管理员设置|
|`GET /health`|无需登录的健康检查|

记录 `kind` 为 `steps`、`vehicles`、`vehicle-records`、`work`、`issues`、`documents`、`items`。新增UUID用于重试去重；修改格式、409选择、同步规则见 [多人编辑](collaboration.md)。未知字段、错误归属和无效输入均被拒绝。操作记录没有修改或删除接口。

项目事务与逐车事务分别沿用 `work` 和 `steps` 接口，界面统一在事务页操作。两者可创建或按原值修改 `chapter`（最多500字）；项目事务调整分类时同时提交 `stage` 与 `chapter`，原值冲突整次拒绝。模板复制的历史 `number` 仍只读，关联资料和物品以 `work_id/step_id` 为准，移动分类不创建副本。

问题的 `responsible_party` 接受最多 100 字的单行名称。首尾空白会自动去除，空字符串在界面显示为「未指定」。问题明细和 Excel 导出使用同一责任方。总览中 `details.issues` 返回未关闭问题，`closed_issues` 返回已关闭问题，两者均包含问题编号、描述和责任方。

项目金额 `amount_fen` 以人民币分存储，取值为 0 到 99,999,999,999,999 的整数或 `null`。未填金额用 `null`。修改金额沿用 `{amount_fen: {from, to}}` 提交原值和新值。

项目人员 `personnel` 是按选择顺序保存的姓名数组，默认值为 `[]`。修改时通过 `{personnel: {from, to}}` 提交完整的原名单和新名单。姓名会去首尾空格、去重，每个姓名最多 100 个字符。

项目创建、总览和快照支持 `visa_records`，默认为空数组。项目可登记至多 100 条签证，同一人员和目的地组合在项目中唯一。各条记录包含 `person`、`destination`、`status` 和 `valid_until`。人员和目的地各限 1–100 个字符，状态支持「待办理」「办理中」「已出签」「免签」「未获签」，有效期为 `YYYY-MM-DD` 或 `null`。通过 `{visa_records: {from, to}}` 提交完整的原列表和新列表。调整项目人员名单会保留已登记的签证。

新建项目可用 `expected_acceptance_date` 提交预计验收日期。项目总览和项目快照均以 `YYYY-MM-DD` 返回日期，未填写时为 `null`。修改时通过 `{expected_acceptance_date: {from, to}}` 提交原值和新值。

## 文件

`GET /files/{id}/preview` 和 `GET /template-assets/{id}/preview` 在核对账号与文件归属后返回预览类型、文件名和大小。文档、表格、幻灯片及压缩包返回有大小限制的内容或目录摘要，超出显示范围时标记 `truncated`。支持的 Office 文件还会列出内嵌插图，`…/preview/images/{index}` 使用清单返回的索引读取单张图片。两个资源入口均支持条件请求，权限检查先于缓存命中。

`POST /projects/{id}/files` 接收 multipart `file`、`owner_kind`（document/issue/visit-task/visit-check/other）、`owner_id`。其他文件不传 owner_id。关联资料、问题、进退场事务或点检项必须存在且属于这个项目。已完成的进退场事务需要先重新编辑才能变更附件；已撤场批次的附件只读，仍可下载。

默认单个文件200MB，`MAX_UPLOAD_MB` 可设置正整数上限。按块写入磁盘，失败清除未提交原件；磁盘使用UUID，不使用客户端路径。活动网页和可执行文件被拒绝，图片类型按实际文件头判断。

`GET /files/{id}` 默认下载原件。`?preview=1` 对经文件头识别的图片、PDF 和常见音视频提供浏览器内联读取及 Range 响应。`DELETE /files/{id}` 软删除，`POST /files/{id}/restore` 在30天内恢复。已删除父资料、问题或项目的文件不能直接下载。

## 普通 Excel

`GET /projects/{id}/export.xlsx` 导出车辆、车辆记录、工作、问题、资料、物品六张表；项目已有进退场批次时，再追加下文说明的四张进退场表。`?kind=vehicles|vehicle-records|work|issues|documents|items` 导出单页签；车辆额外包含每个环节的完成状态、操作者和时间。资料表导出文件名，原始文件仍通过下载接口取得。

车辆、工作、资料和物品支持 `POST /projects/{id}/import/{kind}?preview=1`，multipart上传.xlsx。预览返回新增、更新、错误行、未知车型、数据样例和修订号。确认后重传同一文件，使用 `preview=0&expected_rev=<修订号>`；项目已经变化时要求重新预览。任何错误行使整批拒绝，成功时同一事务保存。可选 `add_models=true` 将未知车型加入车型库。

物品导入确认成功后，`created_items` 列出本次新建物品的 `id` 和 `updated_at`，可直接用于批量删除。清理更早的导入时，可在物品台账勾选需要移除的行。每次最多 5000 件。提交时若有物品版本变化或已有人工流转，整批停止。仅有系统到齐入库记录的物品仍可移除，恢复时可一并看到原入库记录。删除成功后可在操作记录中逐条恢复，保留期为 30 天。

普通导入按车辆编号或清单名称匹配，工作使用阶段和名称联合匹配。表头按中文名称或字段名识别；更新只涉及文件出现的栏目。Excel限制10MB、每张表5000行及解压大小。公式单元格拒绝导入，导出所有单元格显式设为文本，防止用户内容成为公式。

## 生命周期表

`GET /projects/{id}/lifecycle.xlsx` 保留12列：序号、项目名称、项目合同号、型号、配置号、车辆编号、调车时间记录、车号、分类、变更内容、记录人、记录时间。日期如 `2026.5.23`，没有记录的车辆仍导出一行。

`POST /projects/{id}/import/lifecycle` 同样先预览后确认。以车辆编号匹配，已有车仅补充空栏目；以“车辆、分类、内容、记录时间”去重，重复的车辆记录跳过。输入的项目名称和合同号不修改当前项目。

模板使用 `GET /templates/{id}/export.xlsx` 导出「事项内容」主表（含父编号、顺序、检查点和资料要求），导入保留层级，并兼容旧「章节内容」与原四张清单；`POST /templates/import?preview=1` 预览，`preview=0` 新建独立模板，可选表单 `name` 指定模板名。

## 分类、事务配置与物品流转

模板界面以 `chapter` 表示分类，分类内的 `work` 表示事务；`per_vehicle` 控制项目一次或每车一次。事务的 `checks` 为检查要点、`files` 为提交要求、`reference_docs` 为可查看资料、`purchases` 为采购需求，四组配置可同时存在。`parent_id` 指向所属分类，`number` 按分类与事务顺序计算。旧通用行接口和导入格式仍兼容历史行，升级脚本将已有资料、物品和深层事项归入两层结构。

`reference_docs` 保存 `{id,name,asset_id,note}`；`purchases` 保存 `{id,name,spec,quantity,unit,note}`。参考文件必须属于当前模板。`files` 的原字段继续支持，另可用 `blank_asset_id` 指定填写样表。数组与其他字段一同使用 `from/to` 保存，冲突时整次拒绝，不部分覆盖。

`GET/POST /templates/{id}/assets` 列出或上传本模板资料库中的实际文件，上传使用 multipart `file`；`GET /template-assets/{id}` 下载，`?preview=1` 与项目文件使用相同的内联规则。文件上传规则与项目文件一致。选择参考资料与指定空白样表只是关联文件，不生成已提交成果。

创建项目后，参考文件和空白样表复制为项目独立文件；事务的 `reference_docs` 使用 `file_id`，资料清单项通过 `blank_file_id` 提供样表下载。模板之后的修改或删除不影响项目副本。采购生成关联 `work_id` 或 `step_id` 的物品需求，初始库存为零。每车事务的采购数量仍为此事务在项目中的总需求量，不随车数自动相乘。

`GET/POST /projects/{pid}/items/{item_id}/movements` 查看或登记物品流转。`movement_type` 为 receive/borrow/return/issue/transfer/consume/return_owner/adjust；普通流转填 `quantity`，盘点填 `quantity_after` 和原因。借出/领用/退还必须填写 `handler`、`to_location`；归还另填 `loan_id`。`occurred_on` 为发生日期，`from_location`、`note` 为来源与说明。客户端 UUID 保证重试去重，同编号不同内容被拒绝。

项目快照增加 `item_movements`，借出流水含 `returned_quantity` 和 `outstanding_quantity`。`GET /projects/{pid}/item-movements/export.xlsx` 导出完整流转台账。在物品台账点击现场库存数字，可填写盘点后的实际数量。保存时提交一条 `adjust` 流转，`expected_stock_quantity` 传入开始编辑时的库存，`quantity_after` 传入盘点结果。期间库存发生变化会返回 409，并带回当前数量供核对。勾选到齐会按已登记的入库情况补足需求数量，系统将本次补入的数量记为 `arrival_receipt` 流水。取消勾选保留入库和后续借领记录。Excel 导入按物品在本次导入中的最终到货状态处理。借出和归还通过相应流转登记。转移须覆盖全部现场库存，部分放到其他位置应另建台账。

新建 `document` 资料清单时若未提供文件要求，会保存一份同名资料。`PATCH files=[]` 会拒绝并提示至少保留一份；旧数据中的空数组仍按原值读取并兼容生成同名资料。整项编辑可以一次提交多个字段，任何一项原值冲突都不会部分写入。

移动上级或重命名时，清理子树中复制自原父项的冗余 `stage` 并记录审计；不同的自定义阶段保留。空阶段沿父项继承，有子项的根事项可用名称作为默认分组。

历史已到物品可以使用 `POST /projects/{pid}/items/batch-arrival-receipt` 补入库。提交 `items: [{id, updated_at}]`，在同一项目内处理勾选的旧记录。物品需已有到货标记、需求数量大于零，且现场库存、借出数量均为零并无流转流水。

## 进退场、逐项点检与参数备份

项目快照提供 `site_visits`、`visit_tasks`、`visit_checks`，与当前项目的文件共用权限、审计与修订号。进退场对象不加入普通 `kind` 增删改接口，避免绕过归档和完成条件。

|入口|用途|
|---|---|
|`GET /projects/{pid}/site-visits/export.xlsx`|独立导出进退场批次、事务、逐项点检和备份与附件索引四张表|
|`POST /projects/{pid}/site-visits`|客户端UUID、`entered_on`、`entry_note`、`vehicle_ids`，登记下一批次；省略车辆列表为当前全部车辆|
|`PATCH /projects/{pid}/site-visits/{vid}`|按原值修改未归档批次的进场/撤场日期和说明；不能修改名单、序号或状态|
|`POST /projects/{pid}/site-visits/{vid}/prepare-departure`|`departure_on`、`reason`，生成当次撤场事务与备份要求|
|`POST /projects/{pid}/site-visits/{vid}/complete-departure`|校验必做撤场事务和实际附件，完成撤场并归档|
|`POST /projects/{pid}/site-visits/{vid}/tasks`|客户端UUID、名称、`phase`、可选车辆和`required`，补充临时事务|
|`PATCH /projects/{pid}/visit-tasks/{tid}`|按原值修改事务说明|
|`PUT /projects/{pid}/visit-tasks/{tid}/done`|`{done:true/false}` 确认完成或重新编辑，后端检查实际点检结果与备份文件|
|`PATCH /projects/{pid}/visit-checks/{cid}`|使用`from/to`同时保存`result`和`note`，冲突时整次拒绝|

批次状态为 `on_site/preparing_departure/departed`，事务阶段为 `entry/departure`。同一项目仅一个未撤场批次，撤场日期不能早于进场日期，再次进场不能早于上次撤场。批次UUID和准备撤场请求可安全重试，不重复生成事务。登记时保留车辆编号与型号快照，车辆后来删除不抹去历史记录。

点检结果为 `pending/normal/abnormal/unable`。完成点检事务时，必做项必须已有结果；异常项需要说明和有效图片，无法检查需要说明。记录异常或无法检查不等于检查通过。参数备份事务至少有一个有效附件才能完成，每台车参数、项目调度文件和地图文件分别留存。批次归档后禁止修改事务、点检、附件，包括从通用文件接口删除或恢复。

整项目 Excel 导出包含进退场批次、事务、逐项点检以及备份与附件索引。索引包含上传人、时间、文件编号与校验值，原文件通过认证下载接口取得。
