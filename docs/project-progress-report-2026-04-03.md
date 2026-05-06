# 小米小爱音箱语音助手项目进度说明

- 文档时间：2026-04-03
- 项目阶段：第一阶段可运行版本
- 当前目标：以小米小爱音箱 Play `L05B` 作为唯一输入输出设备，完成“唤醒助手 -> 连续对话 -> 调用 OpenClaw 执行任务 -> 语音播报结果”的闭环

## 1. 项目当前结论

当前版本已经不是原始 Demo，而是一个可以真实跑通的第一阶段版本。

目前已经实现：

- 使用小爱音箱 `L05B` 接收用户语音
- 使用小爱音箱 `L05B` 播报助手回复
- 通过 `打开助手` 进入助手模式
- 进入助手模式后支持连续对话
- 支持超时自动退出和语音退出
- 已接入 `OpenClaw` 作为主要任务执行后端
- 任务处理中和任务完成后有语音反馈
- 已加入基础的防误触发、防原生抢答、防自听回灌机制
- 已加入接力日志机制，避免长周期调试时上下文丢失

当前版本已经具备“可演示、可继续扩展、可继续稳定性优化”的基础。

## 2. 当前已经实现的功能

### 2.1 小爱音箱接管输入输出

已实现功能：

- 使用小爱音箱唤醒词唤醒设备
- 用户说 `打开助手` 后进入助手工作模式
- 助手播报 `请开始描述您的问题。`
- 用户说出任务后，助手播报 `您的问题正在处理，请稍等。`
- 任务执行完成后，助手通过音箱播报执行结果
- 一段时间未继续说话时，助手播报 `助手已退出。`

当前意义：

- 满足“第一版必须使用小爱音箱接收和回答信息”的硬性要求
- 用户在使用时能明确知道什么时候进入助手、什么时候收到请求、什么时候退出

### 2.2 连续对话能力

已实现功能：

- `打开助手` 后进入连续会话状态
- 会话中后续问题不需要每次重复说 `打开助手`
- 支持 `退出`、`结束对话`、`退出助手` 等口令退出
- 支持静默超时自动退出
- 会话中保存最近多轮上下文
- 长对话会自动压缩历史，避免上下文越来越大

当前意义：

- 从单轮问答升级为接近真实助手的多轮交互模式
- 在小爱音箱这类设备上实现了“伪连续对话”，可用性明显高于单轮模式

### 2.3 OpenClaw 接入

已实现功能：

- 当前主路由已切换为 `OpenClaw`
- 语音任务会被送入 OpenClaw 执行
- OpenClaw 返回结果后会被压缩为适合播报的中文回复
- 已对 OpenClaw 的输出增加约束：
  - 尽量使用中文
  - 尽量简短
  - 尽量避免输出技术细节
  - 尽量以“已经为您...”这类话术作答

已验证能力：

- 已做过 OpenClaw 落地烟测
- 已验证过 OpenClaw 可在本机执行文件相关动作
- 已验证过 OpenClaw 可通过当前项目链路返回语音结果

### 2.4 小爱设备兼容与控制

已实现功能：

- 已针对 `xiaomi.wifispeaker.l05b` 建立设备 profile
- 已缓存设备能力，避免每次启动重新摸索
- 已固定使用当前验证可用的播报和控制命令：
  - `ttsCommand = [5,3]`
  - `wakeUpCommand = [5,1]`
  - `playingCommand = [3,1,1]`
  - `abortCommand = [3,3]`
- 已加入对原生音乐/原生音频响应的检测与停止处理

当前意义：

- 解决了最初 `L05B` 上“播报不稳定、命令不确定、原生抢答严重”的主要兼容性问题

### 2.5 TTS 与播报链路

已实现功能：

- 建立了统一 TTS Router
- 已支持以下 TTS provider 接口：
  - `xiaoai`
  - `edge`
  - `openai`
  - `custom`
- 当前在 `L05B` 上优先保证“能稳定播出来”
- 已增加播报文本清洗，避免：
  - 输出 `<think>`
  - 输出 Markdown
  - 输出明显技术性内容
  - 输出 `OpenClaw` 英文失败提示

### 2.6 接力日志与调试可追踪能力

已实现功能：

- 每次关键调试节点会自动写入 handoff 文档
- `docs/handoff/LATEST.md` 始终指向最新接力状态
- 原始设备对话会写入 `.runtime/raw-conversations.log`
- 运行日志会写入 `.runtime/migpt-live.out.log`

当前意义：

- 后续继续调试时不会因为上下文压缩丢失项目状态
- 方便定位问题到底出在识别、会话、OpenClaw、播报还是小爱原生抢答

## 3. 这些功能是怎么实现的

### 3.1 整体架构

当前项目已经拆成几个关键层：

- 设备层：负责和小爱音箱的 MiNA / MiIOT 通信
- 会话层：负责进入助手、连续对话、超时退出、退出词处理
- 路由层：决定消息走本地命令还是走 OpenClaw
- LLM / Agent 层：当前以 OpenClaw 为主执行后端
- TTS 层：负责把文本转换成设备可播报的内容
- 日志与接力层：负责记录状态和生成 handoff 文档

### 3.2 小爱设备层实现方式

设备控制核心在：

- [device-backend.ts](/C:/Users/123/Documents/New%20project/src/core/device-backend.ts)
- [base.ts](/C:/Users/123/Documents/New%20project/src/services/speaker/base.ts)

实现方式：

- 使用 `mi-service-lite` 登录小米账号
- 分别拿到 `MiNA` 与 `MiIOT` 控制能力
- 为 `L05B` 设备建立特定命令 profile
- 通过 `MiIOT doAction` 直接下发 TTS 和唤醒指令
- 通过 `MiNA` 兜底播报和播放 URL
- 通过 profile 缓存降低每次启动的探测成本

### 3.3 连续对话实现方式

连续对话核心在：

- [conversation-session.ts](/C:/Users/123/Documents/New%20project/src/core/conversation-session.ts)
- [ai.ts](/C:/Users/123/Documents/New%20project/src/services/speaker/ai.ts)

实现方式：

- 建立 `ConversationSessionManager`
- 定义状态：
  - `idle`
  - `conversation_active`
  - `awaiting_user_turn`
  - `speaking`
  - `conversation_ending`
- 进入助手后开启会话状态
- 每轮用户发言和助手回复都写入最近轮次
- 达到上限后自动压缩历史到摘要
- 静默超时后自动退出并写接力日志

### 3.4 OpenClaw 接入方式

OpenClaw 接入核心在：

- [llm.ts](/C:/Users/123/Documents/New%20project/src/core/llm.ts)
- [index.ts](/C:/Users/123/Documents/New%20project/src/services/bot/index.ts)
- [.migpt.js](/C:/Users/123/Documents/New%20project/.migpt.js)

实现方式：

- 将 `openclaw` 注册为一个 LLM provider
- 启动时自动从 WSL 读取 OpenClaw Gateway 配置
- 将语音任务转换为 OpenClaw `responses` 请求
- 把 OpenClaw 返回结果清洗成适合音箱播报的短句
- 当前配置中将 OpenClaw 设为主 provider

### 3.5 语音播报与抗干扰实现方式

抗干扰与播报核心在：

- [speaker.ts](/C:/Users/123/Documents/New%20project/src/services/speaker/speaker.ts)
- [bridge.ts](/C:/Users/123/Documents/New%20project/src/services/speaker/bridge.ts)
- [string.ts](/C:/Users/123/Documents/New%20project/src/utils/string.ts)

实现方式：

- 对唤醒词、自然问句、退出词做规则桥接
- 对原生音频响应做识别和压制
- 对播报后的短时间窗口增加“防自听”冷却
- 对技术性文本做过滤，避免把内部错误直接念出来
- 对播报文本做长度和句数收缩，尽量适合语音输出

## 4. 当前仍然存在的缺陷

### 4.1 响应速度仍偏慢

现象：

- 从说出任务到开始执行、再到播报结果，整体速度仍偏慢

原因：

- 小爱音箱本身的云端识别链路有延迟
- MiNA / MiOT 接口不是低延迟实时链路
- OpenClaw 执行复杂任务本身也需要时间
- 当前设计为了稳定，加入了多处保护等待与播报完成等待

影响：

- 使用体验不够“秒回”

### 4.2 小爱原生识别不够稳定

现象：

- 有时用户明明说了，设备没有进入我们预期的助手链路
- 有时小爱原生会先抢答

原因：

- `L05B` 的识别和设备云端行为不可完全控制
- 我们能控制的是“收到识别结果之后怎么处理”，但不能完全控制“小爱是否准确识别并上报”

影响：

- 第一声命令偶发不稳定
- 真实环境下仍有设备厂商层面的限制

### 4.3 自听回灌问题尚未完全归零

现象：

- 已大幅改善，但本质上仍属于启发式过滤

原因：

- 设备离扬声器太近、环境回声、播报结束时机等都可能造成误识别

影响：

- 在极端情况下，仍可能出现误判

### 4.4 OpenClaw 输出质量依赖任务类型

现象：

- 简单任务通常表现较好
- 复杂任务的执行稳定性依赖 OpenClaw 当前可用工具和环境

原因：

- OpenClaw 不是纯规则命令器，而是智能代理
- 复杂任务需要工具链、路径、权限、上下文都比较完整

影响：

- 项目已经具备“复杂任务能力”的基础，但不是所有复杂任务都已产品级稳定

### 4.5 本地命令层存在，但当前不是主链路

现状：

- 项目里仍保留了规则命令层，能做：
  - 打开应用
  - 关闭应用
  - 打开网址
  - 打开路径
  - 锁屏
- 但当前正式配置里，主路由已经切到 OpenClaw

影响：

- 本地规则命令层可以作为未来稳定性增强手段
- 但目前不是默认主执行路径

### 4.6 配置安全性与工程化还不够好

现象：

- 目前配置仍偏工程调试型，不适合直接作为正式交付形态

问题包括：

- 凭据管理方式需要进一步整理
- 还没有可视化配置界面
- 还没有完整的安装向导和部署脚本
- 还缺少更系统的真机回归测试清单

## 5. 当前优先级最高的优化方向

### P0：稳定性继续提升

建议继续做：

- 继续优化 `打开助手` 进入链路的稳定性
- 继续降低小爱原生抢答概率
- 继续优化播报后的防自听策略
- 做更多真机回归测试

目标：

- 让进入助手、收任务、播结果的成功率更稳定

### P1：把高频办公动作固化为稳定能力

建议继续做：

- 将高频任务做成明确受控动作
- 例如：
  - 移动文件
  - 复制文件
  - 删除文件
  - 重命名
  - 打开指定软件
  - 打开指定目录
  - 执行固定脚本

原因：

- 这类动作比纯代理型执行更稳定
- 更适合作为演示和第一阶段交付功能

### P2：OpenClaw 与本地规则混合调度

建议做法：

- 高频明确任务走本地规则
- 复杂开放任务走 OpenClaw

原因：

- 可同时兼顾稳定性与能力上限

注意：

- 当前要求是先实现能力，所以现在主路由走 OpenClaw 是合理的
- 但长期来看，混合调度更适合产品化

### P3：TTS 自然度继续优化

建议继续做：

- 增加更自然的云端 TTS provider
- 针对中文回复进一步做句长控制和播报风格优化
- 将“稳定模式”和“自然模式”做成可配置项

目标：

- 在保证 `L05B` 播报成功率的前提下，提高语音质感

### P4：工程化与交付化

建议继续做：

- 增加一份正式部署文档
- 整理环境变量说明
- 补充一套演示话术
- 增加自动化回归脚本
- 清理上游遗留乱码注释和部分脏字符串

## 6. 项目状态

可以概括为：

### 已达到的阶段

- 已打通“小爱音箱收音 + 小爱音箱播报 + 连续对话 + OpenClaw 执行”的完整主链路
- 已具备第一阶段可运行、可演示的版本

### 还未完全解决的部分

- 真实环境下的响应速度仍偏慢
- 小爱原生识别稳定性仍受设备和云端限制
- 复杂任务稳定性还需要更多回归

### 当前最适合的定位

- 现在是“可运行的第一阶段版本”
- 已经可以拿来做功能演示和继续迭代
- 但距离“完全产品级稳定版”还有一段优化工作

## 7. 当前项目文件中最关键的实现位置

- 设备接入与 `L05B` 兼容层：
  [device-backend.ts](/C:/Users/123/Documents/New%20project/src/core/device-backend.ts)

- 连续对话状态管理：
  [conversation-session.ts](/C:/Users/123/Documents/New%20project/src/core/conversation-session.ts)

- OpenClaw provider 与多模型路由：
  [llm.ts](/C:/Users/123/Documents/New%20project/src/core/llm.ts)

- TTS 路由：
  [tts.ts](/C:/Users/123/Documents/New%20project/src/core/tts.ts)

- 助手主行为与进入/退出/处理中提示：
  [ai.ts](/C:/Users/123/Documents/New%20project/src/services/speaker/ai.ts)

- 播报底层与防自听保护：
  [base.ts](/C:/Users/123/Documents/New%20project/src/services/speaker/base.ts)
  [speaker.ts](/C:/Users/123/Documents/New%20project/src/services/speaker/speaker.ts)
  [bridge.ts](/C:/Users/123/Documents/New%20project/src/services/speaker/bridge.ts)

- 机器人主路由：
  [index.ts](/C:/Users/123/Documents/New%20project/src/services/bot/index.ts)

- 当前运行配置：
  [.migpt.js](/C:/Users/123/Documents/New%20project/.migpt.js)

## 8. 最后结论

这个项目当前已经从“可行性验证”推进到“第一阶段可运行版本”。

它已经能够完成提出的核心方向：

- 用小爱音箱作为输入输出设备
- 接入外部智能能力
- 支持连续对话
- 支持语音驱动执行任务

但如果要进入“正式交付版本”，下一阶段最重要的不是继续堆新功能，而是：

- 提升稳定性
- 提升识别成功率
- 提升任务执行成功率
- 提升播报体验
- 完善工程化交付

