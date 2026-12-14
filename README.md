# nelvo

基于 pnpm workspace 和 TypeScript 的 monorepo。

## 环境要求

- Node.js >= 22.19.0
- pnpm 11.24.0（由根目录 `packageManager` 字段指定）

## 目录结构

```text
apps/tui/             # 终端界面与 Agent 事件适配
packages/runtime/     # 配置加载、技能发现、系统提示词、内置工具与 Agent 装配
packages/agent/       # Agent 核心
packages/llm/         # 模型调用
package.json          # 根目录脚本和开发依赖
pnpm-workspace.yaml   # workspace 包路径
tsconfig.base.json    # 共享 TypeScript 编译配置
eslint.config.mjs     # 共享 ESLint 检查配置
pnpm-lock.yaml        # 依赖锁文件
```

## 常用命令

```sh
pnpm install
pnpm dev
pnpm build
pnpm typecheck
pnpm test
pnpm lint
pnpm lint:fix
```

`dev`、`build`、`typecheck` 和 `test` 执行各 workspace 包中的同名脚本；没有定义对应脚本的包会被跳过。

## 终端对话

终端界面使用 `@earendil-works/pi-tui`。TUI 从 `~/.nelvo/config.toml` 加载配置，以启动目录为工作目录加载 `AGENTS.md`、skills 和工具，再用组装好的配置创建 `@nelvo/agent` 的 `Agent`。

```sh
pnpm --filter @nelvo/tui start
```

首次启动会生成默认配置。填写 `[model]` 的 API 密钥后重启。原来使用智谱 GLM Coding Plan 的密钥可以填入以下配置的 `apiKey`。

```toml
[model]
id = "glm-5.3"
provider = "zhipu-coding"
apiKey = "填写你的 API 密钥"
# thinkingLevel = "high"
```

`[model].thinkingLevel` 可选。省略或留空时沿用模型默认行为。请从 `low`、`medium`、`high`、`xhigh`、`max` 中选择模型支持的档位，其他值会导致配置加载失败。已有配置中的 `[runtime].temperature` 和 `[runtime].maxTokens` 需要删除。

在交互式终端中按 Enter 发送、Ctrl+J 换行、Ctrl+C 退出。输入框支持粘贴多行文本。会话历史保存在当前进程。

输入框下方显示启动目录和当前模型。

TUI 默认使用全屏模式，输入框和页脚固定在底部。使用鼠标滚轮或 PageUp / PageDown 浏览消息，Ctrl+Home 跳到开头，Ctrl+End 返回底部。浏览历史时暂停自动跟随新输出，回到底部后恢复跟随；Ctrl+Shift+F 搜索会话内容。退出时恢复主终端屏幕并输出完整会话历史。

## 消息历史与协议数据

`AssistantMessage.content` 保存通用文本和工具调用，可选的 `providerData` 保存适配器专有数据，由 Agent 随消息历史保留和传递。

Responses 适配器通过 `providerData` 保存原始消息、工具调用和 reasoning 项，包括加密推理内容及 `phase` 等字段。数据采用普通对象和数组，消息经过 `structuredClone()` 或 JSON 序列化恢复后仍可重放。仅当 API、provider、模型 ID 和 baseUrl 均匹配时使用原始项，否则从通用 `content` 构建输入；没有 `providerData` 的历史消息继续兼容。

完成后的模型消息应作为不可变记录使用。编辑或压缩 `content` 时，应同时移除 `providerData`，避免下一轮重放旧内容。

## 测试

`@nelvo/llm` 和 `@nelvo/agent` 使用 Node.js 内置的 `node:test` 和 `node:assert/strict`。测试文件放在对应包的 `test/` 下，命名为 `*.test.ts`。测试脚本直接加载 TypeScript 文件，类型检查仍由 `tsc` 执行。

```sh
pnpm test
pnpm --filter @nelvo/llm test
pnpm --filter @nelvo/agent test
```

## 代码检查

`lint` 和 `lint:fix` 在根目录使用统一安装的 ESLint，检查整个 workspace 的 JavaScript 和 TypeScript 文件，子包无需重复安装或配置。共享 flat config 为 JavaScript 启用 ESLint 推荐规则，为 TypeScript 6.0.x 额外启用 typescript-eslint 推荐规则，warning 也会导致命令失败；忽略 `node_modules/`、`dist/`、`build/` 和 `coverage/`。`lint:fix` 自动修复可修复的问题，其余问题需要手动处理。当前不启用依赖类型信息的 lint 规则，类型检查仍通过 `pnpm typecheck` 执行。

## 添加 workspace 包

在 `apps/<应用名>` 或 `packages/<库名>` 下创建 `package.json`，使用唯一包名（例如 `@nelvo/shared`）。采用 ESM 的包应设置 `"type": "module"`。

在包的 `tsconfig.json` 中继承共享配置，并按应用框架或构建工具覆盖配置：

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "rootDir": ".",
    "outDir": "dist"
  },
  "include": ["src", "test"]
}
```

基础配置采用 NodeNext，适用于 Node.js 模块；浏览器应用可根据框架要求覆盖 `module` 和 `moduleResolution`。各包可定义 `build` 为 `tsc -p tsconfig.json`、`typecheck` 为 `tsc -p tsconfig.json --noEmit`。

引用内部包时使用 workspace 协议：

```json
{
  "dependencies": {
    "@nelvo/shared": "workspace:*"
  }
}
```

添加包或修改依赖后执行 `pnpm install` 更新锁文件。可通过 `pnpm --filter @nelvo/shared build` 单独构建指定包。
