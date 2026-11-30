# 候选审阅契约

适用于当前 Agent 内的 CLI 与 MCP 入口。候选在用户明确确认前不进入默认检索或注入。

## 状态

- pending：待审，默认列表显示。
- deferred：已暂缓，默认列表不显示，可用 review-status 查看。
- confirmed：已确认并物化为活跃记忆。
- rejected：已拒绝，保留记录。

## 操作

| 动作 | CLI | MCP |
|---|---|---|
| 列表 | domains candidate list | review_candidates / list_candidates |
| 单条查看 | domains candidate show --id | list_candidates |
| 来源摘要 | domains candidate source --id | candidate_source |
| 来源展开 | domains candidate source --id --expand | candidate_source expand=true |
| 归类 | domains candidate classify --id --domain | 由确认前置完成 |
| 编辑 | domains candidate edit --id --content | edit_candidate |
| 暂缓 | domains candidate defer --id | defer_candidates |
| 恢复 | domains candidate resume --id | resume_candidates |
| 预览 | domains candidate preview --id/--ids | preview_candidate_confirmation |
| 拒绝 | domains candidate reject --id | reject_candidates |
| 确认 | domains candidate confirm --id --preview-hash | confirm_candidates |

## 分组与排序

list 返回 count、groups 和 candidates。groups 按 primary_domain 汇总，未归类记为 unclassified。

sort 支持：

- created：按创建时间升序，默认。
- updated：按更新时间降序。
- domain：按主域分组排序，未归类排在一起。
- status：按审阅状态分组排序。

## 重复与冲突提示

- duplicate_of：同 content_sha256 的其他候选 ID。表示内容重复，确认前应合并或只保留一条。
- conflict_with：同 source_ref 但内容哈希不同的候选 ID。表示同一来源出现不同版本，确认前必须由用户裁决。

两个字段只是提示，不自动合并、不自动拒绝。

## 批量预览

domains candidate preview --ids id1,id2 逐条返回结果。某条未归类或预览失败时，该条返回错误码，其他条目继续，不整体失败。

批量预览不激活候选。确认仍需逐条或显式批量确认，并带预览哈希。

## 来源摘要与展开

默认只返回来源指针和短摘要，不返回原始正文。显式 --expand 才展开来源事件，字节数受预算限制；来源不可见或作用域不匹配时返回错误，不绕过隐私门。

## 边界

- 不自动确认、不自动归类、不自动合并冲突。
- 候选正文编辑后必须重新预览和确认。
- 暂缓和恢复不改变候选正文或来源。
- 列表中的 summary 只用于识别，不是确认依据；确认前必须看预览。
