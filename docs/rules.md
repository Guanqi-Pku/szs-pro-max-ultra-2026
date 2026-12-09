# 三中杀规则维护

服务端保存每局状态并根据当前窗口生成合法操作。玩家界面只展示自己的手牌、可以公开的牌与身份，以及当前能够执行的操作。有权限的玩家手动裁定同样经过服务端校验，结果写入本局战报。规则有争议时，可以撤销上一步再处理。

## 修改角色技能

角色编号、姓名、势力、体力和原技能文本以角色表为准。技能实现按角色编号分布在数个独立模块中。修改某个原技能时，在对应的 `register` 定义内编辑即可。新增规则模块时，从 [`game/index.js`](../game/index.js) 注册，并确保注册发生在读取角色目录之前。 [原角色表](../data/characters.csv)

```js
module.exports = ({ register, offer }) => {
  register(48, '名医', {
    kind: 'reactive',
    globalEvents: {
      afterDamage({ player, subject }, id) {
        const options = player.hand.map(card => ({ cardIds: [card.id] }))
        return offer(player, id, options, '弃一张手牌，为受伤角色判定。', {
          targetId: subject.id,
        })
      },
    },
    resolve(context, action) {
      // 在这里通过 context.api 移牌、判定和结算。
    },
  })
}
```

这段示意了现有技能的注册结构。每个角色技能应只注册一次。新技能标题写入角色表后，也要加到技能目录的对应角色项中，才能被角色面板和引擎发现。 `actions`、`responses` 和用于生成选项的 `hooks` 应能重复计算。实体牌变化、摸牌、公开日志和其他副作用放进 `resolve` 或具体结算步骤。 [技能目录](../game/skills.js)

- `events` 响应技能拥有者的事件。`globalEvents` 可以观察其他玩家，`subject` 表示触发事件的玩家。
- `offer` 把选择交给指定玩家，并在对方选择或跳过后续接结算。目标手牌这样的私密数据通过 `privateCards` 放入当前选择窗口。
- `context.api` 提供移牌、摸牌、判定、伤害和排队方法。实体牌应从原区域移走再进入新区域。印制或移除独立牌时，通过 `cardLifecycle` 通知触发这类事件的技能。
- 通过 `grantSkills` 以来源为单位发放和回收技能。已从别处获得的相同技能仍生效，首次获得时初始化该技能需要的角色旁牌或标记。
- `note` 可标明自动规则采用的具体解释，或列出需要手动补充裁定的分支。新增数值和交互时一起更新说明。

## 新增卡包

在 [`game/cards.js`](../game/cards.js) 的 `packs` 中添加稳定的卡包编号、名字和说明，再用同一编号在 `cardsByPack` 下添加牌种及每种份数。牌的 `kind` 在全项目中保持唯一。可沿用现有的目标类型和效果，也可以为全新玩法接入目标判定及结算代码。大厅会从服务端目录读取新卡包。

## 复现结算问题

1. 记下模式、卡包、角色、当时的阶段和响应窗口。可用手动裁定补齐相关体力、标记和手牌，再重试同一操作。
2. 写自动化复现时，向 `createGame` 传入固定 `seed`。检查 `getLegalActions` 给出的可选操作，并通过 `applyAction` 执行。用 `getPlayerView` 对比各玩家可见的信息。
3. 用 `npm test` 运行回归。修改多步技能时，分别走确认、跳过及目标离场分支。
4. 用 CodeGraph 从 `applyAction`、`resolveEffect` 或技能模块查询影响范围。导出结算战绩可保留胜负和手动裁定次数。

`npm run test:stress` 会用四种模式、三种陪练难度和七个固定种子压测原角色池。每局使用基础卡包或全卡包，并在每步结算后检查实体牌编号。运行结果写到 `runtime/stress-summary.json`，失败时还会留下角色序号、种子序号和最后十个操作。`npm run test:stress -- --varied` 测试 2/3/6/10 人的边界席位。`node scripts/stress.js 2 6` 只重跑指定角色与种子的组合。
