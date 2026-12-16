# Nelvo 内核架构

本文描述 Nelvo 在版本 `0a26a3c` 中如何处理一次用户请求。示例使用 Agent Client Protocol（ACP）连接客户端与 Nelvo，双方通过标准输入输出（stdio）交换按行分隔的 JSON 消息。

**Session 保存会话上下文，Run 管理一次用户请求，Turn 完成一轮模型调用及其触发的工具执行。** 假设用户要求“读一下项目说明，总结启动步骤”。第一轮模型提出读取文件的请求，内核执行 `read`。第二轮模型根据工具结果生成答案。这次交互有一个 Run、两个成功的 Turn。用户接着问“怎么跑测试”时，同一会话创建新的 Run，沿用先前的消息历史。

| 阅读主题 | 主要问题 |
| --- | --- |
| [组件边界](#组件边界) | 哪一层负责模型调用、历史、环境和客户端通信？ |
| [会话装配](#会话装配) | 工作目录、配置、技能和工具如何进入会话？ |
| [工具执行与权限](#工具执行与权限) | 何时请求授权？哪些工具可以并行？ |
| [运行生命周期](#运行生命周期) | 谁拥有运行状态？为什么模型完成后会话仍可能忙碌？ |
| [事件机制与通知交付](#事件机制与通知交付) | 文本和工具事件如何到达客户端？通知失败后如何收尾？ |
| [故障定位](#故障定位) | 如何区分执行失败、通知阻塞和连接关闭？ |
| [扩展与验证](#扩展与验证) | 修改某一层时应保持哪些行为？ |

## 组件边界

下图实线表示主要调用，虚线表示通过宿主接口发起的权限请求。图中省略了类型依赖。

```mermaid
flowchart TB
    Client["ACP 客户端"] -->|stdio| Router["AcpAgent"]
    subgraph ACP["@nelvo/acp"]
        Router --> Session["AcpSession"]
        Session --> Request["AcpRun"]
        Session --> Host["AcpHost"]
        Request -->|通知| Host
    end
    subgraph RT["@nelvo/runtime"]
        Runtime["AgentRuntime"] --> Adapter["RuntimeRun"]
        Runtime --> Tools["内置工具"]
    end
    subgraph Core["@nelvo/agent"]
        Agent["Agent"] --> Run["AgentRun"]
        Run --> Loop["runAgentLoop"]
    end
    Session --> Runtime
    Request --> Adapter
    Runtime --> Agent
    Adapter --> Run
    Loop -->|调用模型| LLM["@nelvo/llm · stream"]
    Loop -->|执行| Tools
    Loop -.->|AgentHost.requestPermission| Host
    Host -->|更新和权限请求| Client
```

| 包 | 核心职责 |
| --- | --- |
| `@nelvo/llm` | 将模型 API 的响应统一为文本、工具调用和终止事件，定义消息与模型上下文 |
| `@nelvo/agent` | 维护历史、控制单次执行、驱动多轮模型调用、校验参数并调度工具 |
| `@nelvo/runtime` | 根据目录与配置装配 Agent，创建工具，为工具事件补充展示信息 |
| `@nelvo/acp` | 处理连接和会话路由，转换请求、通知及结果，向客户端请求授权 |

`AgentHost` 是 Agent 调用外部能力的接口。Agent 只知道可选的 `requestPermission` 回调。ACP 在创建 Runtime 时注入绑定了 `sessionId` 的 `AcpHost`，将权限选择转换为 `allow` 或 `reject`。普通更新由 `AcpRun` 调用同一个 Host 的 `notify` 发送。这样，工具循环无需认识 SDK 或会话 ID。

## 会话装配

1. stdio 入口将标准输入输出转为 ACP SDK 的 NDJSON 流，为连接创建一个 `AcpAgent`。当前绑定了 `initialize`、`session/new`、`session/prompt` 和 `session/cancel`。
2. `session/new` 校验 `cwd` 是可访问的绝对目录，再调用 `loadConfig` 读取用户配置目录中的 TOML 配置。文件缺失时创建默认模板。会话创建成功且连接仍接受会话时，才将其注册到 `sessions`。
3. `AgentRuntime.create` 根据模型 ID 和 provider 选择模型，提取 API key、推理强度及轮次限制，发现技能、创建工具、构建系统提示词，最后用空历史和宿主创建 Agent。
4. `session/prompt` 按 `sessionId` 找到会话。`AcpRun.start` 将文本块用换行连接，拒绝非文本块或全空白输入，再创建单次运行。

相同 `cwd` 下的两个会话拥有独立的 Agent、历史和运行状态，但仍可访问同一组磁盘文件。一个会话内的运行互斥不会阻止另一个会话写入相同文件。

### 环境信息如何进入模型

- 技能发现按优先级依次检查工作目录的 `.nelvo/skills`、配置目录的 `skills` 和 `~/.agents/skills`。同名技能保留先发现的有效项。
- 系统提示词包含工具说明、当前工作目录，以及从全局配置目录和项目目录读取的指令。指令按全局、项目的顺序加入，同一真实文件只加载一次。存在 `read` 工具时，提示词列出可用技能的名称、描述和路径，正文由模型按需读取。
- 工具注册机制将工厂保存在模块级列表里。每次创建 Runtime 都用当前目录上下文实例化一组工具，并检查工具名是否为空或重复。
- 模型适配层根据 `model.api` 选择 `openai-completions` 或 `openai-responses`。Agent 消费统一的 `StreamEvent`。Responses 适配器还可以在助手消息的 `providerData` 中保存供历史重放使用的原始条目。修改助手内容时应移除旧的重放数据。

以上装配发生在会话创建阶段。后续 prompt 复用该 Runtime，不会逐次重新扫描技能或读取配置文件。

## 工具执行与权限

以读取项目说明为例。模型输出的 `toolcall_delta` 可能只包含一部分参数，循环等待完整助手消息，再从 `content` 中提取 `toolCall` 并按名称查找工具。

```mermaid
sequenceDiagram
    participant L as Agent Loop
    participant H as AcpHost
    participant C as 客户端
    participant T as read 工具
    L->>L: 发布 tool_execute_start 并校验参数副本
    L->>H: requestPermission(toolCall, signal)
    H->>C: session/request_permission
    C-->>H: 返回选项
    H-->>L: allow 或 reject
    alt 明确允许本次
        L->>T: execute(args, context)
        T-->>L: 返回内容
    else 拒绝且运行未被取消
        L->>L: 构造带 isError 的工具结果
    end
    L->>L: 发布 tool_execute_end
    L->>L: 按调用顺序写入工具消息
```

`executeSingleTool` 使用 TypeBox 校验参数。工具不存在或参数无效时，跳过权限请求与执行。接入 ACP 时，只有明确选中 `allow_once` 才会放行。没有提供权限回调的宿主会跳过询问。

`executeAgentTools` 以一条助手消息内的全部工具调用为一批决定调度方式。

| 同批工具 | 执行方式 | 可观察的顺序 |
| --- | --- | --- |
| 两个 `read` | 通过 `Promise.all` 并行 | 执行事件可以交错，工具结果消息按模型调用顺序写入 |
| `read` 与 `edit` 或 `write` | 任一工具要求 `sequential`，整批串行 | 前一个工具结束后再开始下一个 |

工具的 `content`、`isError` 和调用 ID 组成回传模型的 `ToolResult`。文件变更等附加信息放在 `tool_execute_end.data`，由 Runtime 校验后交给界面。这样客户端能展示 diff，模型历史无需额外保存一份用于展示的旧文件内容。

## 运行生命周期

理解一次请求的关键是区分三个时间点。`run_end` 表示 Agent 已得出结果，`AgentRun.start()` 返回的 Promise 落定时 Agent 已释放运行位置，`AcpSession.prompt()` 还会等待本次通知处理结束。**只有最后一步完成，同一会话才可接收下一个 prompt。**

### 对象的存续范围

| 对象 | 何时创建 | 何时结束或释放 | 持有的状态 |
| --- | --- | --- | --- |
| `AcpAgent` | stdio 入口建立连接时 | 连接关闭后调用 `dispose()` | 已注册会话、创建中的会话、客户端能力 |
| `AcpSession` | `session/new` | 会话释放，当前入口由连接关闭触发 | Host、Runtime、当前 AcpRun |
| `AcpHost` | 创建会话时 | 随会话解除引用 | 客户端与固定的 `sessionId` |
| `AgentRuntime`、`Agent` | 装配会话时 | Runtime 委托 Agent 释放 | 工具实例、配置、消息历史和跨 Run 事件流 |
| `AcpRun` | 接受有效 prompt 时 | 执行和通知两侧都结束后，会话清空引用 | 运行句柄、结果 Promise、外部取消标记 |
| `RuntimeRun` | `runtime.createRun()` | 复用底层 AgentRun 的生命周期 | 相同的 ID、转换后的事件流、委托方法 |
| `AgentRun` | `agent.createRun()` | 启动失败或执行终结 | 独立 ID、状态、取消控制器、局部事件流 |
| Turn | 循环开始一轮模型请求时 | 产出助手消息与工具结果，或本次尝试中断 | 当前模型响应和一批工具调用 |

`RuntimeRun` 是对象适配器。`AgentRun` 拥有执行状态和 `AbortController`，`AcpRun` 负责协议响应。三者描述同一次请求，只有一条模型执行路径。

### 从创建到释放

```mermaid
stateDiagram-v2
    [*] --> ready: createRun
    ready --> running: start 获取 Agent 运行位置
    ready --> finished: 获取失败，局部流 error
    running --> running: cancel 发出 abort 信号
    running --> finished: run_end 后完成局部流并释放
    finished --> [*]
```

`Agent.createRun` 只创建句柄。调用方可以先订阅，再执行 `AgentRun.start`。开始运行时才检查 Agent 是否正在释放或已有运行，并取得当时的配置、历史和工具。消息数组和工具数组是浅拷贝。

- 可以预先创建多个句柄。同一 Agent 同时只允许一个运行，冲突请求直接失败，不排队。
- 每个句柄只能启动一次。获取运行位置失败也会进入 `finished`，局部流发出 `error`，`start()` 拒绝，且不会发布 `run_start` 或 `run_end`。重试需要新句柄。
- `cancel()` 仅在 `running` 时调用 `abort()`。启动前调用不会预先取消，结束后调用旧句柄也不会影响下一次运行。
- 正常取得执行位置后，先发布 `run_start`，执行结束时发布含结果的 `run_end`，再在 `finally` 中完成局部流并释放 Agent。因此在 `run_end` 或局部 `complete` 的同步回调内启动下一个 Run 可能仍遇到互斥检查。直接使用内核时应等待 `start()` 落定。

### 一次带工具调用的请求

图中以“读取项目说明并总结启动步骤”为例。为突出等待关系，省略权限往返和部分增量事件。

```mermaid
sequenceDiagram
    participant C as 客户端
    participant S as AcpSession
    participant P as AcpRun
    participant R as RuntimeRun
    participant A as AgentRun
    participant L as Agent Loop
    C->>S: session/prompt
    S->>P: start(runtime, host, prompt)
    P->>R: 创建句柄并订阅 events$
    P->>R: start()
    R->>A: start()
    A->>A: 获取上下文并发布 run_start
    A->>L: runAgentLoop
    L->>L: 第一轮请求模型并执行 read
    L-->>A: 工具执行事件
    A-->>R: 发布带 runId 的事件
    R-->>P: 补充工具展示信息
    P-->>C: 通过 Host 提交通知
    L->>L: 第二轮带上工具结果请求模型
    L-->>A: 文本增量及完整消息
    A-->>R: message_update
    R-->>P: text_delta
    P-->>C: 提交文本通知
    L-->>A: completed
    A->>A: 发布 run_end，完成局部流，释放 Agent
    A-->>R: RunResult
    R-->>P: 执行完成
    P->>P: 等待剩余通知结束并确定响应
    P-->>S: PromptResponse
    S->>S: finally 清空 currentRun
    S-->>C: end_turn
```

#### 两层互斥保护不同的资源

`Agent.acquireRun` 保护同一份历史，避免两个运行同时读写上下文。`AcpSession.prompt` 保护会话的请求顺序。即使模型已经停止生成，只要上一条 `session/update` 仍在发送，会话就保留 `currentRun`，新的请求会得到 `Session is already running.`。

如果应用只需要执行结果，可以使用 `runtime.prompt(text)`。需要在首个事件之前订阅，或只取消指定执行时，使用 `runtime.createRun(text)`。具体用法见[事件订阅示例](#订阅示例)。

### Turn、重试与历史

`runAgentLoop` 首先检查 `maxTurns`，默认 20，要求为正安全整数。通过检查后，循环只在开始时发布一次用户消息。每次尝试调用 `runAgentTurn`，后者消费模型流、执行工具、发出工具消息并返回这一轮的结果。

```mermaid
flowchart TD
    Begin["写入本次用户消息"] --> Ask["请求模型"]
    Ask -->|成功| Tools{"助手要求调用工具？"}
    Tools -->|否| Done["completed"]
    Tools -->|是| Exec["执行工具并追加助手与工具消息"]
    Exec --> Limit{"达到 maxTurns？"}
    Limit -->|是| Max["maxTurns"]
    Limit -->|否，重置重试计数| Ask
    Ask -->|尝试抛错| Abort{"已取消？"}
    Abort -->|是| Cancel["cancelled"]
    Abort -->|否| Retry{"已重试 5 次？"}
    Retry -->|否，发布 turn_retry| Ask
    Retry -->|是| Err["error"]
```

图中省略了调用前、消费模型流和工具结束后的取消检查。轮次上限与重试次数分别计算。

- **轮次上限**。一轮没有工具结果时立即返回 `completed`。若最后允许的一轮执行了工具，则返回 `maxTurns`。例如 `maxTurns = 1` 时，工具可以执行，但模型没有下一轮来总结结果。
- **执行重试**。未取消的尝试抛错时，用当前循环历史重试，最多额外尝试 5 次。成功完成带工具的轮次后清零重试计数。用户消息不会因这种重试而重复写入。
- **工具失败**。参数无效、授权被拒或工具执行抛错通常会生成 `isError: true` 的工具结果。模型可以在下一轮看到该结果。若取消信号已经触发，循环会在检查点退出。

#### 两份历史何时更新

| 数据 | 更新位置 | 作用 |
| --- | --- | --- |
| Agent 跨 Run 的 `messages` | `Agent.handleRunEvent` 收到每个 `message_end` 时追加 | 下一个 Run 获取上下文的来源 |
| 当前循环的 `runContext.messages` | 起始历史加用户消息，每轮成功返回后再追加助手和工具消息 | 下一次模型请求和本轮重试的输入 |

这两份数组的更新时机不同。取消或通知失败不会回滚已完成的消息，也不会撤销已经执行的文件修改。用户重新发送 prompt 会创建新的 Run，并再次写入用户消息。涉及写操作时，需要考虑前一次运行已产生的副作用。

### 取消和响应优先级

`session/cancel` 经 `AcpAgent` 和 `AcpSession` 到达 `AcpRun.cancel()`。它记录 `cancelRequested`，再通过 `RuntimeRun.cancel()` 调用 `AgentRun.cancel()`。同一个 `AbortSignal` 传给模型流、权限回调和工具。取消是协作式的，已经开始的操作需要自行响应信号。

通知失败则直接调用 `RuntimeRun.cancel()`，保留通知错误，不设置外部取消标记。两条路径最终都由 `AcpRun.execute` 使用 `Promise.allSettled` 等待执行与通知，按下表从上到下选择首个匹配结果。

| 条件 | ACP 结果 |
| --- | --- |
| 通知处理 Promise 拒绝 | 抛出通知处理错误 |
| 执行 Promise 拒绝 | 抛出启动或执行异常 |
| `finishReason = error` | 抛出 `result.error` |
| 已收到外部取消，或 `finishReason = cancelled` | `cancelled` |
| `finishReason = completed` | `end_turn` |
| `finishReason = maxTurns` | `max_turn_requests` |

例如，Runtime 已返回 `completed`，最后一条文本通知仍在发送。这时客户端取消，底层 AgentRun 已无法中断，但 `cancelRequested` 仍有效。通知成功结束后客户端收到 `cancelled`。若该通知失败，则优先报告通知错误。

### 关闭与资源释放

1. 连接入口等待 `connection.closed`，在 `finally` 调用 `AcpAgent.dispose()`。
2. `AcpAgent` 清空会话表，同时处理正在创建的会话。创建失败由原请求报告，创建成功的会话也会被释放。所有释放任务结束后，用 `AggregateError` 汇总释放失败。
3. `AcpSession.close` 取消当前 Run，等待其结果落定，再释放 Runtime。释放开始后拒绝新 prompt。
4. `AgentRuntime.dispose()` 委托给 `Agent.dispose()`。空闲时立即完成全局流，有运行时先取消，等 `releaseRun` 完成全局流。重复释放复用已有清理工作。

释放依赖底层执行和通知最终结束。若某次写入一直 pending，等待它的 prompt 和会话关闭也会一直等待。详见[通知交付的限制](#通知交付的限制)。

## 事件机制与通知交付

要显示当前回答，订阅 `RuntimeRun.events$`。要观察同一个 Agent 的多次运行和配置变化，订阅 `AgentRuntime.events$`。要判断运行是否成功，读取 `start()` 的结果。**局部流的 `complete` 只表示本次事件发布结束，取消和运行错误也可能正常完成事件流。**

### 从模型流到两条订阅路径

模型适配器提供异步生成器，循环按需读取下一条模型事件。Agent 通过 RxJS 的 `Subject` 把事件同步广播给当前订阅者，外部通过只读的 `Observable` 订阅。名称末尾的 `## 事件机制与通知交付

要显示当前回答，订阅 `RuntimeRun.events$`。要观察同一个 Agent 的多次运行和配置变化，订阅 `AgentRuntime.events$`。要判断运行是否成功，读取 `start()` 的结果。**局部流的 `complete` 只表示本次事件发布结束，取消和运行错误也可能正常完成事件流。**

 表示可订阅的流。每个事件通过 `next` 送达，`complete` 表示流已完成，`error` 表示流因异常终止。

```mermaid
flowchart TD
    Model["LLM · AsyncGenerator&lt;StreamEvent&gt;"] -->|for await| Loop["Agent Loop · LoopEvent"]
    Loop -->|附加 runId| Publish["AgentRun.publish"]
    Life["run_start 和 run_end"] --> Publish
    Publish -->|先调用 emit| Global["Agent.handleRunEvent"]
    Global -->|更新历史后转发| All["Agent.events$"]
    Config["config_update"] --> All
    Publish -->|再调用 next| Local["AgentRun.events$"]
    All -->|map 和 share| Runtime["AgentRuntime.events$"]
    Local -->|map 和 share| Single["RuntimeRun.events$"]
    Single --> Observe["AcpRun.observeUpdates"]
    Observe -->|筛选并转换| Host["AcpHost.notify"]
```

`AgentRun.publish` 对同一事件先调用 Agent 的回调，再向局部 Subject 发布。Agent 在转发 `message_end` 前先更新历史。全局流和局部流都包含本次运行的事件，同时订阅两者来拼接文本会得到重复输出。

| 层级 | 事件类型 | 订阅范围与终止方式 |
| --- | --- | --- |
| 模型 | `StreamEvent` | 单次模型请求的异步生成器，适配器输出 `done` 或 `error` 等事件 |
| 循环 | `LoopEvent` | 通过回调上报轮次、消息和工具事件，不携带 `runId` |
| 单次运行 | `AgentRunEvent`、`RuntimeRunEvent` | 有 `runId`，包含运行边界。运行结束时完成，获取运行位置失败时发出 RxJS `error` |
| 跨运行 | `AgentEvent`、`RuntimeEvent` | 还包含没有 `runId` 的 `config_update`，单次运行结束后保持可用，Agent 释放时完成 |

`AgentRuntime` 分别在两条路径上执行 `map` 和 `share()`。同一条 Runtime 流的多个订阅者共享上游转换。全局流与局部流各自转换，工具描述函数应避免副作用。两条路径都没有历史回放，晚订阅会错过已发布的事件。

### 订阅示例

以下函数接收已装配的 Runtime，打印当前 Run 的文本增量，并将执行结果交给调用方。订阅在 `start()` 前建立，因为 `run_start` 可以在调用 `start()` 时同步发布。

```ts
import type { AgentRuntime } from "@nelvo/runtime"

export async function printReply(runtime: AgentRuntime, prompt: string) {
  const run = runtime.createRun(prompt)
  const subscription = run.events$.subscribe({
    next(event) {
      if (event.type === "message_update" && event.event.type === "text_delta") {
        process.stdout.write(event.event.delta)
      }
    },
    error(error) {
      console.error("运行事件流中断", error)
    },
  })

  try {
    return await run.start()
  } finally {
    subscription.unsubscribe()
  }
}
```

这个示例用于独立终端程序。ACP 的标准输出承载协议消息，接入 ACP 时应通过 `AcpHost.notify` 发送更新。取消指定运行请调用该句柄的 `run.cancel()`，仅解除订阅不会停止模型或工具。

`subscribe` 不会等待异步回调返回的 Promise。若调用方必须等所有异步写入结束，需像 `AcpRun` 一样单独跟踪通知的完成状态。

### 事件如何映射为客户端更新

以一次先调用 `read` 再输出总结的 Run 为例。下表合并了连续的增量事件，省略可选进度和重试。

| 阶段 | Agent / Runtime 可见事件 | ACP 客户端可见内容 |
| --- | --- | --- |
| 用户输入 | `run_start`，用户的 `message_start` 和 `message_end` | 输入来自原请求，不回发 |
| 第一轮模型生成调用 | `turn_start`，助手消息开始，`message_update` 内的 `toolcall_*`，助手消息结束 | 暂不显示未拼装完成的工具参数 |
| 工具开始 | `tool_execute_start`，Runtime 补充 `info` | `tool_call`，状态 `pending`，含标题、类别、位置和原始参数 |
| 请求授权 | 通过宿主回调等待用户选择 | 独立的 `session/request_permission` 请求 |
| 工具执行 | 可选的 `tool_execute_update` | `tool_call_update`，状态 `in_progress` |
| 工具结束 | `tool_execute_end`，随后为工具消息和 `turn_end` | 同一 `toolCallId` 的 `completed` 或 `failed` 更新 |
| 第二轮总结 | 新的 `turn_start`，助手消息中的 `text_delta` | 每个文本增量对应一条 `agent_message_chunk` |
| 完成 | `text_end`、`message_end`、`turn_end`、`run_end` | 不重复发送全文，等待通知结束后返回 prompt 响应 |

转换分为两步。

1. `AgentRuntime.toRuntimeRunEvent` 为工具开始事件提供 `kind` 和 `title`。参数通过校验后才尝试调用 `describe` 补充标题与位置，描述失败时使用默认信息。结束事件的 `data` 只有通过 `RuntimeToolDataSchema` 才会向上传递。
2. `AcpRun.toSessionUpdate` 选择协议需要的事件。成功的文件操作可以生成 `diff`，其他结果用文本展示。`rawOutput` 来自工具结果的 `content`。模型输出的工具参数片段与实际工具执行分属不同阶段。

文本按到达顺序拼接，工具按 `toolCallId` 关联。并行工具可能先后交错，不能用“最近一次开始的工具”推断某条更新属于谁。

### 通知如何收尾

`AcpRun.observeUpdates` 在启动执行前订阅局部流，返回一个 `Promise<void>`。以下流程说明它如何处理正常完成与异常。

```mermaid
flowchart TD
    Source["RuntimeRun.events$"] --> Guard{"已记录失败？"}
    Guard -->|是| Drop["忽略后续事件"]
    Guard -->|否| Map["转换并过滤无对应更新的事件"]
    Map -->|有更新| Send["mergeMap 提交 notify"]
    Source -->|流异常| Catch["catchError 记录失败并返回 EMPTY"]
    Map -->|转换抛错| Catch
    Send -->|通知拒绝| Fail["fail 保留首错并取消底层 Run"]
    Catch --> Fail
    Catch --> Drain["等待上游结束及所有在途通知落定"]
    Source -->|正常完成| Drain
    Send -->|单项处理结束| Drain
    Drain --> Result{"是否有失败？"}
    Result -->|有| Reject["抛出保留的异常"]
    Result -->|无| Resolve["通知处理完成"]
```

#### 为什么使用 mergeMap

`mergeMap` 允许多次 `notify` 同时等待。当前 Host 直接调用 SDK 的 `client.notify`，写入顺序依赖当前 SDK 的发送队列。`notify` 的 Promise 表示本地发送操作的结果，不提供客户端已展示内容的确认。替换传输实现时，需要重新验证提交顺序与实际写入顺序。

例如，第一条文本通知尚未完成时，第二条 `tool_call` 已经产生，随后 Agent 发起权限请求。权限请求直接经过 Host，不经过通知流。如果改用 `concatMap`，`tool_call` 可能仍在等待第一条通知完成，权限请求却已提交给 SDK。当前做法允许工具开始通知在发起权限请求前提交。

#### 首次失败与在途通知

- `failure` 是本次订阅的局部状态。第一次失败先记录错误，再调用底层 `run.cancel()`。后续失败不覆盖首错。若取消同步抛错，`AggregateError` 同时包含两份异常。
- `catchError` 位于 `mergeMap` 上游。源流异常或事件转换抛错时，它调用 `fail` 并返回 `EMPTY`，让下游继续等待已提交的通知。
- 每个 `notify` 在 `mergeMap` 内独立捕获异常。通知失败后，前置 `filter` 忽略新事件，已提交的写入继续等待，直到上游和在途任务都结束。
- `lastValueFrom` 设置了 `defaultValue: undefined`，没有任何可发送事件时也能完成。最后若存在 `failure`，则向 `execute` 抛出，由其结合执行结果决定响应。

用户主动取消时，`cancelRequested` 只影响最终响应和底层执行，不会设置通知失败标记。因此取消期间仍可能发送工具收尾事件。

## 故障定位

| 现象 | 首先检查 |
| --- | --- |
| 同一段文本出现两次 | 是否同时消费全局和局部流，或将 `text_end` 的全文追加到 `text_delta` 后 |
| 首个事件丢失 | 是否在 `start()` 后才订阅，或让共享流在没有订阅者时断开 |
| 收到 `run_end` 后会话仍忙 | 是否还有 `host.notify()` 未落定，见[两层互斥](#两层互斥保护不同的资源) |
| 模型失败但 RxJS 没有进入 `error` | 检查 `RunResult.finishReason`。模型的 `error` 事件会先进入循环重试和结果处理 |
| 通知失败后无法重试 | 检查连接是否仍存活。单次失败不会主动删除会话，但连接关闭会释放该连接的全部会话 |

### 通知交付的限制

当前 `mergeMap` 没有显式并发上限。慢写入可能积累大量待完成的 Promise，单次永不落定的通知还会阻塞 Run 和会话释放。`observeUpdates` 没有设置单项超时。仅将发送串行化仍会积压尚未处理的事件。

## 扩展与验证

| 变更目标 | 责任边界 | 应验证的行为 |
| --- | --- | --- |
| 接入模型 API | LLM 适配器负责将供应商响应转换为统一的模型事件 | 增量可拼成完整消息，工具参数可解析，异常与正常完成可区分 |
| 修改轮次和重试 | Agent Loop 决定何时继续调用模型 | 模型失败重试时不重复写入用户消息，达到轮次上限时保留已完成的工具结果 |
| 调整运行互斥和取消 | Agent 管理执行位置，ACP 会话管理请求占用期 | 旧句柄不能取消新 Run，通知收尾期间取消仍返回 `cancelled`，真实运行错误优先 |
| 新增内置工具 | Runtime 创建工具实例，Agent 校验参数并调度 | 工具名唯一，授权被拒时不执行，展示用的附加数据不进入模型消息 |
| 修改事件转换 | Runtime 提供工具信息，ACP 选择客户端可见事件 | 文本只追加一次，并行工具按调用 ID 关联，局部流结束后全局流仍可接收下一次运行 |
| 调整通知发送 | ACP 负责提交更新并等待在途通知 | 让第二条通知先失败、第一条稍后失败、第三条保持等待。应只触发一次内部取消，等第三条结束后报告第二条的错误 |

验证会话复用时，应分别模拟单条通知失败与整个连接关闭。前者在连接可用时允许用户发起新的 Run，后者会释放该连接下的全部会话。
