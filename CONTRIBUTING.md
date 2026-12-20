# 如何验证与参与

## 反馈一个能复现的问题

在 Issues 里写明：操作系统与 DSH 版本、桌面版或双端版、预期结果、实际结果、最少复现步骤。涉及图谱显示时请附窗口大小、缩放比例和经裁切的虚构数据截图。不要提交原始日志和聊天键。详见[隐私说明](PRIVACY.md)。

## 本地验证

使用独立源码副本，在仓库根目录执行。Node.js 22.13.0 或更新版本；打包需要 Python 3.10+ 标准库。无需 npm 安装、联网、QQ 登录或真实记忆库。

```sh
node tools/preflight.mjs
node tools/test.mjs
python tools/package.py
```

Windows 的 Python 命令也可能是 `py -3`。第一步检查清单与宿主版本声明，实际 DSH 兼容性仍需由插件管理器判定。第二步在分离的进程里跑 11 组测试，使用临时数据目录与合成样本；损坏快照用例会主动触发暂停写入的提示，以最终退出码和 `Suites: 11/11 passed` 为准。

第三步根据固定文件清单在 `dist/` 生成桌面版和双端版 ZIP，并输出 `SHA256SUMS.txt`。两版运行代码相同，只有包内配置不同。打包程序会检查默认补丁、入口、版权文本与部分敏感值格式。已有输出与新内容不同时会停止；请保留旧包并在干净的副本中重建。不同压缩库版本可能影响 ZIP 字节，验收时可逐文件比对内容。

## 代码地图

- [宿主入口](dsh-memory-brain/lib/index.js)：调用工具、会话上下文、路由与生命周期。
- [客户端](dsh-memory-brain/lib/client.js)：可读的分发源码，直接由 DSH 载入，不依赖外部构建目录。界面改动直接在此维护。`ui/projection.inc.js` 是投影测试使用的对应片段；修改该段时同步更新两处，测试会检查一致性。
- [存储](dsh-memory-brain/lib/orbit/store.js)、[生命周期](dsh-memory-brain/lib/orbit/engine.js)、[图谱数据](dsh-memory-brain/lib/orbit/atlas.js)、[轨迹](dsh-memory-brain/lib/orbit/trace.js)。
- [双端适配](dsh-memory-brain/QQ适配.md)：桥接与可选数据源。测试夹具里的聊天编号都是示例输入，不是使用者配置。

## 提交改动

一个改动解决一个问题。说明影响范围，补上最小测试，给出验证结果。请勿在仓库中的补丁里填写真实聊天键，不要将本机兼容层、用户目录、构建缓存和备份放入 PR。新增第三方代码时请注明来源与许可。修改记忆读写或可见性时，至少复测桌面、已绑定聊天、其他聊天、无有效绑定四种情形。
