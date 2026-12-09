# 三中杀 AI 训练记录

2026 年 12 月 8 日 · 斗地主与陪练版

## 上桌方式

运行 `npm start` 或双击 `启动三中杀.cmd`。在房间为陪练席选择「大师」即可使用模型。标准版只需要 Node.js 22 或更新版本。服务在 CPU 上执行紧凑权重，RTX 4060 Laptop GPU 用于训练和批量推理验证。四档共用同一套游戏规则。大师档启用学习选将及场内分层策略，斗地主保留经过对照的原叫分策略。临时对照时可设置 PowerShell 环境变量 `$env:SZS_LEARNED_BOT = '0'` 后启动。

[交互报告](../reports/三中杀AI训练与决策树.html) · [发布配置](../models/decision-tree/deployment.json) · [原始评测与训练曲线](../reports/ai/)

## 多层决策树

```mermaid
flowchart TB
  Start["房间阶段"] --> Setup["选将及斗地主叫分"]
  Start --> Game["出牌、技能与应答窗口"]
  Setup --> Draft["模式及可见身份的角色价值模型"]
  Setup --> Bid["规则叫分策略"]
  Game --> Legal["真实规则引擎给出合法操作"]
  Legal --> Rank["规则大师与角色专项逻辑生成候选"]
  Rank --> Intent["评分第一层 · 行动意图"]
  Intent --> Targets["评分第二层 · 目标与影响范围"]
  Targets --> Leaves["评分第三层 · 牌、材料和具体选项"]
  Leaves --> Gate["与规则先验合成并核对改选门槛"]
  Gate --> Resolve["房间提交 · 规则引擎结算"]
```

| 层 | 输入与输出 |
| --- | --- |
| 合法操作 | 引擎处理阶段、使用次数、时机、距离、技能状态和牌的归属。唯一合法动作直接提交。多候选窗口最多评估 10 个叶节点。弃牌和牌堆排序额外构造满足规则的组合。 |
| 意图 | 用 144 维角色视角编码阶段、公开阵营或自己的隐藏身份、生命和资源、手牌类型、公开装备与判定、待处理事件、技能产物和私下展示。网络按当前实际出现的 12 类意图给分。 |
| 目标 | 依据目标及其公开关系、体力、手牌数、装备、判定、连环和多目标分布打分。广域牌和单一目标各按引擎候选处理。 |
| 操作 | 用 136 维编码牌种、花色、点数、转化、付费材料、堆顶堆底次序、实体牌状态、技能选项，以及规则评分先验。叶分数来自意图分、目标分和状态条件下的操作分。 |
| 执行门槛 | 合成分数为 `1.5 × 归一化规则先验 + 模型系数 × (意图 + 0.5 × 目标 + 操作)`。模型要超过基线及当前模式门槛才改选。濒死救援可以调整支付材料，救援或放弃由对应的规则策略判定。高价值闪避和可继续的高价值出牌也有保护。 |

身份局的规则大师以公开事件推断各席对主公的态度。模型编码使用自己的身份、公开主公、可见目标特征和规则先验。牌堆顺序读取限于当前技能实际展示的牌，可见旁置牌按正反面规则读取。私下展示手牌或身份时，只对收到该窗口的行动者提供相应提示。训练过程中使用全状态规则引擎跑到结算，在线模型只用视角特征打分。 [观察编码](../game/tree-features.js) · [服务端推理](../game/trained-bots.js)

| 专项机制 | 实际处理 |
| --- | --- |
| 绝顶、智顶、整个牌堆的顶底操作与改判 | 根据当前和下一位摸牌者、公开延时牌需要的花色与点数生成顺序。模型读取已展示的前两张位置及堆底端特征，提交时校验每张牌恰好出现一次。 |
| Phys、Bio、印牌、贪赃及落马 | 分析选择的实体牌、所在区域、归库顺序、面值和代价。被移除牌、印出的实体牌和视为使用分别由规则引擎管理。房主要印的牌由房主决定，印牌结算后的合法窗口由陪练继续。 |
| Vibe Research、群师、Agent、发型、舞者 | 使用角色专项评分评估注册收益、付费、重复使用、寄存和顺序，模型对合法候选再次排序。 |
| 对骂、宴请、多目标、执教及阵亡续局 | 由引擎逐次询问每个有权限的座位。模型逐窗口评价本次材料、目标和时机，已有角色策略处理跨步代价。 |
| 斗地主、师生双股剑 | 飞扬、跋扈、农民救济沿用当前规则。师生双股剑的师生异阵营条件使用原势力字段，单独处理发动、目标弃牌或令出杀者摸牌这些窗口。 |

视觉报告提供真实规则引擎生成的候选树及分数组成。场内网络宽度为 32、共 10,698 个参数。前向计算的成本按候选数线性增长。深层分支的胜负反馈在离线采样阶段计算，在线决策使用单窗分层打分。

## 三轮场内训练和一轮选将训练

第一版从随机初始化学习原规则大师，再用自博弈和反事实调整。第一版 6,498 个完成局提供 246,908 条动作样本，覆盖五种模式和 77 名角色。固定角色换座时，模仿权重较大时表现下降，首轮自博弈模型全权重在一对一约落后 7.26 个百分点。由此切换到更完整的角色及窗口特征，并将学习增量与原规则先验融合比较。 [V1 训练记录](../reports/ai/training-runs.json) · [早期换座](../reports/ai/tree-calibration-rl1.json)

| V2 实验 | 采样尝试 / 完成 | 样本数（留出） | CUDA 优化时间 | PyTorch 峰值显存 |
| --- | ---: | ---: | ---: | ---: |
| 模仿与局面价值 | 10,500 / 10,494 | 235,719（23,210） | 15.89 秒 | 723.0 MiB |
| 混合自博弈 | 6,000 / 5,999 | 217,138（20,519） | 10.81 秒 | 666.7 MiB |
| 反事实分支 | 10,500 / 10,493 | 22,300（2,058） | 3.07 秒 | 86.5 MiB |

1. **模仿起步。** V2 从随机权重开始。角色按席轮转，牌包混合，少量探索规则分接近的操作，再以规则动作监督策略头，以真实终局标注局面价值。数据在完整对局层按编号模 11 留出。验证集规则动作首选 82.73%，合法窗口意图首选 78.88%，价值 Brier 为 0.1795。模仿准确率衡量相似程度。
2. **混合自博弈。** 每局随机选择一组座位，由当前模型以温度 0.78 作带探索的决策，其余座位使用规则大师。保留实际选择和行为概率，对 105,254 条由模型执行的记录使用裁剪重要性比率、胜负优势、KL 锚定和模仿损失。对局结果用实际胜者标注，平局记 0.5，队友赢也按所在阵营规则记胜。
3. **反事实优化。** 在同一状态比较原选择和一个分数接近的候选，分别走真实引擎最多 124 个后续操作。保留差距达到门槛的分支偏好，其中 5,771 条的两支均到达真实终局，10,319 条偏好替代动作。未结束分支的价值代理权重降至 45%。留出偏好加权准确率约 53.76%，说明单条未来轨迹及截断价值仍有较强噪声。最终部署权重按对局结果选择。
4. **开局模型。** 用之前五模式每种 50,001 局的强度联赛，训练共享角色和模式身份嵌入。它处理 77 名角色与 10 个模式身份组合，60 个留出单元的二元交叉熵从模式身份均值先验的 0.6276 降到 0.5836。斗地主按地主或农民估计选将，身份局在底牌未分配时用该玩法的平均价值。

模仿、自博弈及反事实采样耗时分别为 25.22、18.64 和 401.50 秒。V2 训练覆盖全部角色和七类可见动作窗口。模仿及自博弈语料分别出现 143 个技能或窗口技能 ID。被动技由规则引擎运行，部分稀有组合缺少足量实战样本。可按角色和窗口查阅次数。 [训练曲线与覆盖数据](../reports/ai/training-runs.json) · [既有五模式角色联赛](../reports/三中杀五模式强度与陪练决策.html)

## 调参与独立对照

校准 A 改变学习权重和开局策略。学习选将在五种模式均有正差值。把模型叫分与选将合用时，斗地主差值降到 −3.29 个百分点，只替换叫分则为 −17.54。主动争取地主身份降低了以赢下牌局为目标的表现，发布使用规则叫分策略。校准 B、C 使用另外两个随机序列和多种牌包、桌人数，同步测试更小的动作系数与门槛。发布按模式配置 0.32–0.43 的系数与 0.36–0.65 的门槛。

| 发布模式 | 动作权重 | 系数 | 改选门槛 |
| --- | --- | ---: | ---: |
| 一对一 | 反事实 | 0.32 | 0.36 |
| 身份局 | 反事实 | 0.43 | 0.64 |
| 组队对抗 | 反事实 | 0.32 | 0.36 |
| 自由混战 | 自博弈 | 0.36 | 0.65 |
| 斗地主 | 自博弈 | 0.36 | 0.65 |

独立实战使用新种子、固定轮换席位和同一份合法规则。每个配对使用同一局种子跑两局，其中 AI 与规则大师的座席互换。场内对照固定双方角色。完整对照给各席同一组候选角色，双方分开选将。斗地主同时复用房间实际叫分结算。每种模式交替测试默认卡包、全包和基础包。身份、组队和自由混战带少量变人数桌。

每对计算模型席和规则席的得胜率差值，95% 区间以完整配对为统计单元。达到步数上限或发生错误的对局另列计数。多人局中队友可能使用不同策略。表中衡量每个控制席的实际胜负，角色胜率受选将频率与队友影响。完整对照衡量从选将到结算的表现，固定角色对照衡量场内阶段。

| 模式 | 完整对照完成局 | AI 得胜率差值与 95% 区间 | 固定角色完成局 | 场内得胜率差值与 95% 区间 |
| --- | ---: | ---: | ---: | ---: |
| 一对一 | 51,170 | +22.52 [21.87, 23.16] | 6,390 | −0.03 [−0.44, 0.38] |
| 身份局 | 51,134 | +6.83 [6.48, 7.18] | 6,382 | +0.49 [0.20, 0.79] |
| 组队对抗 | 51,166 | +29.31 [28.58, 30.04] | 6,398 | +0.44 [−0.23, 1.10] |
| 自由混战 | 51,166 | +10.08 [9.72, 10.44] | 6,396 | +0.21 [−0.25, 0.66] |
| 斗地主 | 51,166 | +10.35 [9.91, 10.80] | 6,392 | −0.44 [−0.92, 0.05] |

差值单位为百分点。完整联赛共 255,802 个完成局，耗时 644.37 秒。固定角色联赛共 31,958 个完成局，耗时 305.30 秒，与完整联赛重叠运行。完整联赛有 101 局、固定角色联赛有 29 局达到 2,300 操作上限，其所在配对均从胜率分母扣除。两组的非法动作结算错误计数均为零。完整流程的五模式改善可重复，场内观察只有身份局区间高于零。斗地主场内对照主要减分出现在农民席，地主席变化较小。

[校准 A](../reports/ai/v2-calibration-a.json) · [校准 B](../reports/ai/v2-calibration-b.json) · [校准 C](../reports/ai/v2-calibration-c.json) · [完整对照](../reports/ai/ai-final-full.json) · [固定角色](../reports/ai/ai-final-field.json)

## 扩大固定角色复测与局部调参

把首轮固定角色对照放大八倍，并换用新的角色和牌序种子。同一套配置分别覆盖五种模式，按角色和身份记录结果。扩大试验继续保留全包、基础包和变人数桌。

从反事实语料取两条分支都打到真实终局的 5,771 组偏好，训练两个小模型。每个模型各使用 5,257 组训练、514 组留出。第一套学习候选总分的差值，第二套训练时从分支对比中扣掉规则先验，让权重学习补充的部分。两套在同一留出集上的偏好准确率分别为 55.25% 和 56.03%，GPU 优化分别耗时 5.09 秒和 4.93 秒，峰值各 84.9 MiB。

以另一套 1,024 对固定种子的联赛比较七种入场方式。默认终局权重用于所有窗口时，五模式的点估计都低于规则大师。较有潜力的改法集中在少数窗口。仅在出牌阶段启用残差权重时，组队和自由混战的点估计分别为 +0.68 和 +0.35 个百分点。斗地主只给农民启用原自博弈权重的点估计为 +0.23，只给地主启用时为 −0.62。随后用独立种子，让这三个候选直接与首轮发布策略交手，每个候选安排 6,500 对换座对局。

| 模式 | 扩大固定角色完成局 | 相对规则大师的差值与 95% 区间 | 调参候选相对原发布方案 |
| --- | ---: | ---: | ---: |
| 一对一 | 51,160 | −0.07 [−0.22, 0.09] |  |
| 身份局 | 51,118 | +0.03 [−0.07, 0.13] |  |
| 组队对抗 | 51,170 | −0.12 [−0.36, 0.12] | +0.09 [−0.65, 0.84] |
| 自由混战 | 51,170 | −0.09 [−0.25, 0.07] | +0.10 [−0.28, 0.47] |
| 斗地主 | 51,162 | −0.06 [−0.24, 0.12] | −0.16 [−0.43, 0.10] |

扩大复测共 255,780 个完成局，资格赛共 38,968 个完成局，校准联赛共 55,250 个完成局。差值单位为百分点。扩大复测中五个区间均跨过零，首轮固定角色身份局的约半个百分点收益在更大的独立样本中收窄到 +0.03。三个候选对原发布版的区间也跨过零。大师档的通用场内模型采用首轮发布系数，角色专项另行复测。五种模式的完整流程收益仍以选将为主。

放大复测中的两次异常来自同一组身份局座次互换。分贝在拼点窗口保存了旧手牌候选，牌离手后陪练仍尝试读取其点数。候选改为按目前的手牌刷新，双方材料仍在时才一并取出。两个原种子换座局已通过。修复后复跑同批身份局，51,120 局完整结束，达到操作上限的对局为 61 局，异常计数为零。精工的无点数代打借得奇算时采用正常出杀次数，也有专项回归用例。 [分贝原种子回归](../reports/ai/ai-decibel-regression.json) · [身份局修复后复测](../reports/ai/ai-large-field-identity-fixed.json)

[放大固定角色复测](../reports/ai/ai-large-field.json) · [窗口和身份校准](../reports/ai/ai-window-calibration.json) · [候选与原发布方案直接对决](../reports/ai/ai-candidate-qualification.json)

## 低胜率复杂角色专项

从既有强度联赛选出 15 名复杂且偏弱的角色。用同种子、同座位、同身份及同对手逐一做配对。测试时只替换焦点角色的打法。先比较两个专项评分强度，再独立复测 20 个角色与玩法组合。对较接近上线门槛的组别续跑一次。另做巨佬的随机阵容与固定印牌阵容实验。独立复测和补充机制实验共 112,898 个完成局，另有五模式校准样本。

最终启用 8 人、13 个角色与模式组合。文智丽的生发更重视可见队友收益和自身掉血代价，yyf 更谨慎消耗翻面回合，教务处汪小明按当前体力、翻面状态与目标威胁选择秃威。sp赵文华用胜点把握、牌量、翻面损失及偿还成本决定分贝。随机发型 gq 的选牌会读公开发型及手牌耗尽风险。求原谅 江神按敌我和对方回合结束的预计手牌选择贴心顺序，刘少按自身剩余手牌、潜在盟友与负担评估招募。

巨佬在随机阵容里的测试结果接近持平。运动员 qyc 和李义国同时在场时，印牌和移除窗口明显增多。独立复测中，巨佬专项在三人斗地主提高 9.43 个百分点，在四人自由混战提高 8.04 个百分点。配置只在这两个实测玩法、人数及阵容组合启用。舞王僵尸的费用调整和书法大师的虫飞调整也做了独立复测，结果见专项报告。 [逐角色胜率与技能次数](../reports/三中杀复杂角色专项调参.md) · [专项原始指标](../reports/ai/hero-specialization.json)

## RTX 4060 Laptop 验证

环境为 Windows、Python 3.13.9、PyTorch 2.11.0+cu128 和 8 GB RTX 4060 Laptop GPU。两套导出各取 200 个真实决策窗口，覆盖每模式 40 个，逐元素比对 Node 与 CUDA。两套策略分数最大误差均为 0.00000286，价值最大误差约 0.00000012。GPU 批次峰值约 10.95 MiB，200 个窗口一批分别为 1.59 ms 和 2.54 ms。Node 对 3,269 个多分支窗口测量包含合法候选生成、特征与模型推理的单窗延时，两个模型的 P95 约 0.57 ms，P99 约 1.07–1.08 ms。CUDA 与 Node 批次口径不同。 [反事实运行验证](../reports/ai/tree-v2-cf-runtime.json) · [自博弈运行验证](../reports/ai/tree-v2-rl-runtime.json)

## 复现

在本目录用 PowerShell 执行。从轮次语料继续训练可以沿用已有 `runtime/ai` 目录。训练依赖只装进虚拟环境。

```powershell
npm ci
python -m venv runtime/ai-venv
$trainer = "runtime/ai-venv/Scripts/python.exe"
& $trainer -m pip install torch==2.11.0 --index-url https://download.pytorch.org/whl/cu128
& $trainer -m pip install numpy==2.5.4

node scripts/tree-lab.js collect --workers=14 --matches=10500 --series=tree-teacher-v2 --seed=630450 --rate=.13 --explore=.07
& $trainer scripts/train-decision-tree.py --data runtime/ai/tree-teacher-v2 --name tree-v2-bc --epochs 10 --batch 768 --seed 4065

node scripts/tree-lab.js collect --workers=12 --matches=6000 --series=tree-selfplay-v2 --seed=720413 --rate=.21 --temperature=.78 --model=runtime/ai/checkpoints/tree-v2-bc.json
& $trainer scripts/train-decision-tree.py --data runtime/ai/tree-selfplay-v2 --name tree-v2-rl --stage rl --init runtime/ai/checkpoints/tree-v2-bc.pt --epochs 6 --batch 768 --lr .0005 --seed 4066

node scripts/tree-lab.js collect --workers=13 --matches=10500 --series=tree-counterfactual-v2 --seed=822716 --rate=.125 --horizon=124 --model=runtime/ai/checkpoints/tree-v2-bc.json --compare
& $trainer scripts/train-decision-tree.py --data runtime/ai/tree-counterfactual-v2 --name tree-v2-cf --stage preference --init runtime/ai/checkpoints/tree-v2-bc.pt --epochs 10 --batch 384 --lr .00065 --anchor .58 --seed 4067
& $trainer scripts/train-draft-value.py

node scripts/tree-lab.js eval --workers=18 --pairs=25600 --series=ai-final-full --seed=8567261 --varied-packs --wide --character-stats --only=full --deployment=models/decision-tree/deployment.json
node scripts/tree-lab.js eval --workers=6 --pairs=3200 --series=ai-final-field --seed=8567261 --varied-packs --wide --character-stats --only=field --deployment=models/decision-tree/deployment.json

foreach ($model in @("tree-v2-cf", "tree-v2-rl")) {
  node scripts/probe-decision-tree.js "models/decision-tree/$model.json"
  & $trainer scripts/verify-decision-tree.py "models/decision-tree/$model.pt" --report "reports/ai/$model-runtime.json"
}
node scripts/archive-ai-results.js
node scripts/build-ai-report.js
npm test
```

复跑发布评估时，配置指向当前发布权重。若要评估重新训练的权重，把对应 JSON 和 Pt 文件放入一个试验目录，复制发布配置与选将文件，并把 `--deployment` 指向该目录。各校准文件保留所用随机序列、配对数、系数、门槛与结果。模型的 SHA-256 见归档。 [模型与训练参数](../reports/ai/results.json)

放大复测和专项微调的入口如下。资格赛的 `--control` 参数使用发布策略作为对手。输出中的候选方案继续用 `neural` 字段记录，对手用 `baseline`。

```powershell
& $trainer scripts/train-decision-tree.py --data runtime/ai/tree-counterfactual-v2 --name tree-terminal --stage preference --init runtime/ai/checkpoints/tree-v2-bc.pt --terminal-only --epochs 12 --batch 256 --lr .00064 --anchor .58 --seed 4071
& $trainer scripts/train-decision-tree.py --data runtime/ai/tree-counterfactual-v2 --name tree-terminal-residual --stage preference --init runtime/ai/checkpoints/tree-v2-bc.pt --terminal-only --residual-pairs --epochs 12 --batch 256 --lr .00064 --anchor .72 --seed 4072
node scripts/tree-lab.js eval --workers=13 --pairs=25600 --series=ai-large-field --seed=9931427 --varied-packs --wide --character-stats --only=field --deployment=models/decision-tree/deployment.json
node scripts/tree-lab.js eval --workers=9 --pairs=6500 --series=ai-candidate-qualification --seed=5981103 --wide --varied-packs --character-stats --only=field --modes=teams,free,landlord --deployment=runtime/ai/checkpoints/qualification.json --control=models/decision-tree/deployment.json
```

资格赛候选文件由校准结果固定。组队和混战指向 `tree-terminal-residual.json`，系数 0.38、门槛 0.29、窗口 `["play"]`。斗地主指向 `tree-v2-rl.json`，系数 0.36、门槛 0.65、身份 `["farmer"]`。资格赛沿用固定角色，将候选文件的 `draft` 设为 `false`。

角色专项校准及复测使用独立脚本。专项报告中的每次联赛数据含角色、模式、系数、桌面种子标签、对数及窗口选择次数。

```powershell
node scripts/hero-tuning.js --workers=17 --pairs=400 --series=hero-calibration-v1
node scripts/hero-tuning-report.js --prepare
node scripts/hero-tuning.js --workers=17 --pairs=1700 --series=hero-qualification-v1 --selection=runtime/ai/hero-qualification-plan.json
node scripts/hero-tuning.js --workers=5 --pairs=850 --series=hero-phys-normal --heroes=hero_073 --blends=1 --recipe=phys-cycle
node scripts/hero-tuning.js --workers=5 --pairs=1100 --series=hero-phys-companions --heroes=hero_073 --modes=landlord,teams,free --companions=hero_060,hero_072 --blends=1 --recipe=phys-cycle
node scripts/hero-tuning.js --workers=6 --pairs=2300 --series=hero-phys-confirmation --heroes=hero_073 --modes=landlord,free --companions=hero_072,hero_060 --blends=1 --recipe=phys-cycle
node scripts/hero-tuning-report.js
```

临界候选的追加试验以专项报告记录的四组配置运行 `scripts/hero-tuning.js`，用 `--series=hero-borderline-confirmation` 和 `--pairs=2600`。报告脚本默认只生成结果，传入 `--publish` 时才写入大师的角色配置。

## 后续迭代判据

下一阶段应从实战中抽出很少见的技能窗口，以及发布模型与规则大师意见相反的局面。对每个候选多次从行动者可见的信息构造合法未来轨迹，再以真实阵营结果给偏好加权。优先解决斗地主保守应答和身份局后期协作，按农民、地主及主反忠内分别统计。训练良好仍须在另一组随机种子及固定选将下复测。在能稳定增益的窗口提高这些分支的权重，再用相同硬件复核延迟。这个版本的固定角色实战提升较小，选将是已经证实的主要强度来源。
