# 修复顺序与验证

1. 校验会话切换目标：A 切到 B 时不能接受 C；保留无指定文件的新建语义。
2. 保留原消息图片：重新生成、编辑重发均按原顺序携带图片，纯文本不变。
3. 处理切换取消：立即返回取消，禁止继续轮询或发送。
4. 修正列表筛选：超过 40 条时保留当前会话和最近更新的旧会话，按实际活动排序。
5. 缓存会话摘要：验证复用与失效；历史刷新不阻塞重发，过期结果不覆盖新列表。

Run `node --test test/unit/host/pi-view-provider.test.mjs test/unit/host/session-store.test.mjs` and `npm run verify`. Review `git diff --check`. Revert a failing step with its tests before continuing if the regression cannot be resolved.
