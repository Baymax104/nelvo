# tui-components Specification

## Purpose

规定 Nelvo 终端组件的布局、消息更新和资源清理行为，确保全屏与普通屏幕下的会话展示和输入交互保持一致。

## Requirements

### Requirement: 组件布局
界面 MUST 保持历史区独立滚动、底部编辑区固定和普通屏幕兼容。

#### Scenario: 退出全屏
- **WHEN** 历史超过视口并退出全屏
- **THEN** 主屏幕输出完整历史

### Requirement: 消息与交互
适配器 MUST 保持提交锁、分片排序、并行工具状态与解除绑定时的资源清理。

#### Scenario: 重试
- **WHEN** 已有完成文本和新草稿时发生重试
- **THEN** 保留完成文本，移除草稿并结束待处理工具动画

#### Scenario: 提交未完成
- **WHEN** 收到 run_end 但 prompt 尚未返回
- **THEN** 禁止重复提交
