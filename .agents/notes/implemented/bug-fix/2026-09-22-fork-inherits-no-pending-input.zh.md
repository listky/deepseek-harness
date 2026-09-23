# Agent Note: fork 以空 inbox 开始

Status: implemented

English | [中文](2026-09-22-fork-inherits-no-pending-input.md)

## Problem

用户输入在任何轮次领取它之前就进入持久 inbox。控制器的省略 `atSeq` 默认值会在遇到尾随的 `agent/inbox/spliced` 时停止边界游走，但落在被复制 prefix **内部**的输入仍会被继承：显式 `atSeq` 就是精确的包含式切点，而某个轮次在它排队的输入仍待处理时停止——Stop 控件以 `keepInbox: true` 取消当前轮次——就会让这条插入留在所选 `turn/end` 之前。[已归档的轮次切点决策](../../archived/bug-fix/2026-09-11-session-controller-fork-turn-cut.md)排除了在该关闭事件之后接纳的输入，并有意不处理这一情形。

从这样的 Session fork 出的子会话会把该插入当作自己的待处理输入继承下来。此时发送子会话的第一条提示词，会先去回答父会话排队的消息：子会话为一个它的用户从未在此发送过的输入运行了轮次，而新提示词在它后面等待。注入的 `next-step` 上下文会出现同样的重复。

## Decision

持久 `inbox` 投影只 fold 位于该 Session fork 继承切点及其后的 `agent/inbox/spliced` 事件，切点由 fold 状态以 `inheritedEventCount` 携带（[dsh-agent](../../../../packages/core/agent/src/types.ts) 中的 `InboxProjectionState`，fold 位于 [dsh-agent-loop](../../../../packages/core/agent-loop/src/inbox.ts)）。待处理输入是驱动器已接纳但尚未领取的工作，因此属于接纳它的那个生命周期：父会话继续投递它已接纳的内容，而由任意 prefix 构造出的子会话——用户 fork、委派的 fork 种子，以及二者的恢复——都以空 inbox 开始。

被复制的事件与父 prefix 逐字节相同，因此谱系、投影缓存身份、遥测拼接与 `session/end-seed` 边界都保持原有含义，改变的只是 fold 的起点；wire 值仍是那两份待处理列表：其 `viewSchema` 会剥掉 host 专属的切点，因此客户端渲染子会话队列所用的 fold，与驱动器领取所用的完全相同。fold 状态的 `stateVersion` 升到 2，使按旧语义写入的持久缓存行被丢弃，而不是被继续向前应用。

## Alternatives considered

**在种子中丢弃或改写继承来的 `agent/inbox/spliced` 事件。** 种子必须从 seq 0 连续，丢弃事件会重编号其后每个事件，破坏 `sourceEventSeqs` 与投递水位；改写载荷则破坏 prefix 在谱系、投影缓存身份与遥测拼接上的保真性。

**扩展控制器的边界游走以跳过中间的 inbox splice。** 这条插入并非尾随事件，跳过它要么意味着切在该输入所属轮次之前——丢弃调用方所选的用户消息与结果——要么以重编号事件重建 prefix。复制 prefix 的其他读取方（委派种子、恢复）仍会把这条插入 fold 进自己的 inbox。

**在创建时向子会话追加一条清空 splice。** 该删除会记录一次用户从未发出的取消（`outcome: 'canceled'`），会让父会话的排队消息出现在子会话的 transcript 与 trajectory 中，而且 `clear()` 无法在后续恢复时区分父会话的待处理消息与子会话自己的消息。

**不动 fold，改在 `ReactLoopInbox` 中过滤。** 该门面读取投影 fold 出的列表，其 splice 也使用同一套下标；再加一层过滤就必须复刻投影已经拥有的下标运算，而且任何冷读取方（队列变更、客户端快照）都看不到这一修正。

## Consequences

fork 不再复制父会话排队或注入的输入，且规则在整个项目内一致：驱动器、客户端队列与冷读取方服务同一份 fold。该规则与 `agent-team` 读取目标 Session 邮箱时的做法一致——它只 fold 从 `inheritedEventCount` 起的事件。父会话的待处理消息绝不会出现在 fork 出的子会话中，因此子会话的 transcript 会与它仍然存储的复制日志不同；自行从原始事件 fold `agent/inbox/spliced` 的读取方（`SteeringHistory`、客户端的 next-step 分类器）保持各自坐标，只在子会话自身后缀内归类 steering。提升 `stateVersion` 会在升级后首次读取时丢弃每个 Session 的一行投影缓存。

## Verification

`packages/core/agent-loop/tests/inbox.spec.ts` 固定该 fold：父会话有待处理消息时，fork 出的子会话读到空 inbox，其自身 append 与 remove 作用于自身坐标，而父会话保留其待处理消息。`packages/api/session-controller/tests/session-fork.host.spec.ts` 运行生产 loop：把输入排在挂起轮次之后、执行 `cancel(..., { keepInbox: true })`，再在该轮次的 `turn/end` 处 fork，子会话的 inbox 为空，且只有一次模型请求，仅携带父会话更早的提示词与子会话的新提示词。
