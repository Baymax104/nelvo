## Why

界面布局、流式消息和工具动画共用一个闭包，修改单个组件时难以判断状态归属。

## What Changes

将视图迁入 ui，按组件拆分展示和交互，保留 attachAgent 接口与原生 pi-tui 渲染。

## Capabilities

### New Capabilities

- `tui-components` 规定界面组合、消息更新和资源清理行为。

### Modified Capabilities

无。

## Impact

仅调整 apps/tui 的 UI 及其导入路径。无新增依赖。
