# Polyrhythm Bastion — 不変条件

ゲームのルール層（`src/game/audio/phaseModel.ts` と `src/game/sim/*.ts`）が**常に**満たすべき性質の一覧。
それぞれ「プロパティベーステスト（PBT）で検証」か「証明スケッチ」のどちらかで裏付けている。

```
npm test                       # 全テスト（52 件、数秒）
npm run test:watch
FC_RUNS=5000 npx vitest run    # 試行回数を増やしたソーク（tests/setup.ts が読む）
```

- テストは純粋ロジックだけを対象にする（DOM・WebGL・AudioContext は使わない）。
  `Game`（`game.ts`）はルールを自前で持たず、ここに挙げた関数を呼ぶだけにしてある。
- 乱数は `tests/support.ts` の `mulberry32(seed)` で固定できる。fast-check が出した反例の
  seed をそのまま再現テストにできる。
- 共通の検査は `tests/checks.ts`（`expectSaneStats` / `expectOfferable` / `expectSaneWave`）。
  **新しいカード種別を足すと `expectOfferable` がコンパイルエラーになる**（`never` チェック）。
  出現条件の検査を足すまでテストが通らない。

## 1. 拍の位相モデル（`audio/phaseModel.ts`） — `tests/phaseModel.prop.test.ts`

| # | 不変条件 | 裏付け |
| --- | --- | --- |
| P1 | `phaseAt(t)` は拍数・テンポ・軌道解放をいつ何回変えても連続（C0）で単調非減少。切替の瞬間に位相は動かない | PBT（任意の設定列 × 任意の待ち時間） |
| P2 | `0 <= cyclePosAt(t) < 1`（開始前・長時間経過後を含む） | PBT |
| P3 | 設定が変わらない間、`scheduleUntil` をどんな刻み幅で呼んでも、各拍はちょうど1回・時刻順に発行される | PBT |
| P4 | 設定を途中で変えても、同じ軌道の拍が重複・逆行しない（時刻は厳密に増加、通し拍番号 `cycle*n + beatIndex` は 1 ずつ進む） | PBT + 修正（反例 3・4） |
| P5 | 1周の同時着弾グループ数は `coincidencesPerCycle()` と一致し、各イベントの `coincidence` は対称（同じ瞬間の全員が同じ値） | PBT |
| P6 | 共鳴ノードの通過は、テンポやノード数を変えても厳密に時刻順 | PBT |
| P7 | `nearestResonance(t)` は本当に最寄りの通過を返し、`|delta| <= interval / 2`。開始前は最初の通過 | PBT |
| P8 | `scheduleResonanceUntil` は刻み幅に関係なく各通過をちょうど1回発行する | PBT |
| P9 | `setResonance` で 1→2→3 と増やしても二重発火・逆行がなく、通過は 1周の等分グリッド上にある | PBT |

**証明スケッチ（P1）**: 位相は区分線形 `anchorPhase + (t - anchorTime) / cycleSec`。`updateConfig` は
`anchorPhase := phaseAt(atTime)`, `anchorTime := atTime` と置き直すだけなので、切替点で左右の値が一致し（C0）、
各区間の傾き `1 / cycleSec` は正。よって単調。

## 2. カード（`sim/cards.ts`） — `tests/cards.prop.test.ts`, `tests/phase2.prop.test.ts`

| # | 不変条件 | 裏付け |
| --- | --- | --- |
| C1 | 合法な取得列（最大 70 枚）のどの時点でも、威力・弾速・半径・発射数・貫通・スプラッシュ・スロウ・パルス・バースト・反撃波の全計算値が有限かつ正 | PBT（`expectSaneStats`） |
| C2 | `0 < slowFactor < 1` | PBT |
| C3 | `cardPool()` は上限に達したカード・条件を満たさないカード（解放前の軌道、Wave が早すぎる等）を出さず、id の重複もない | PBT（`expectOfferable`） |
| C4 | `rollOffers()` は `min(3, プールの大きさ)` 枚で、id は全て異なり、全てプール内 | PBT |
| C5 | プレビューの計算 = 本番の計算: `copyStats` + `applyCardStats` の結果は `applyCardToRun` 後のステータスと完全一致し、元のステータスを書き換えない | PBT |
| C6 | `copyStats` は全フィールドを写し、配列を共有しない | PBT |
| C7 | `guardHeal`: HP は減らず、最大値を超えず、最大 HP はちょうど `guardMaxHp` 増える | PBT |
| C8 | プールが空になるのは全カードが上限のときだけ（そのとき全軌道解放・全て 9 拍） | PBT |
| C9 | **Accelerando**: `cycleSec === cycleSecAt(tempoLevel)`、`MIN_CYCLE_SEC <= cycleSec <= 3.2`。到達できる各段は前段より 0.2 秒以上短い（空振りの段が無い） | PBT + 列挙 |
| C10 | **新カードの出現条件はちょうど**: Resonant Shatter ⇔ 軌道C 解放済み かつ 上限未満 / Cadence Break ⇔ Wave ≥ `cadenceFromWave` かつ 上限未満 / Crescendo・Accelerando ⇔ 上限未満 | PBT（必要十分の両方向） |
| C11 | `shatterMult = 1 + 0.45 × Lv`、`cadenceFactor ∈ [0, 1]`、カード無しでは装甲を一切削らない。`crescendoMult >= 1` で STREAK に対して単調、STREAK 0（MISS 直後）は必ず ×1 | PBT |
| C12 | **リロール**: 場の枚数と同じ枚数を配り、id は重複せず、全て取得可能。プールに余裕がある限り元の場のカードは出ない（戻るのは穴埋めのときだけで、その枚数は `max(0, 枚数 − 新顔の数)` ちょうど）。ラン自体は一切変えない | PBT |

## 3. ウェーブ（`sim/waves.ts`） — `tests/waves.prop.test.ts`, `tests/phase2.prop.test.ts`

| # | 不変条件 | 裏付け |
| --- | --- | --- |
| W1 | `spawns` は時刻順。最初の敵は `SECTORS.telegraphSec` 以降（警告なしで来ない） | PBT |
| W2 | 各セクターは `t0 <= t1`、方向は 1〜2 本。セクターは順に開き、2つ前のセクターが閉じてから警告が始まる（警告アークのスロットが衝突しない） | PBT |
| W3 | **警告は正直**: 全ての敵は、出現時刻に点灯しているセクターの弧（±`halfWidth`）の内側から入る | PBT + 修正（反例 2） |
| W4 | 5 Wave 目ごとにそのステージのボスがちょうど 1 体（Twin Prism は正反対の 2 体）。他の Wave にボスはいない | PBT |
| W5 | `hpMult >= 1`、`1 <= speedMult <= 1.45 × max(speedFactor)`、ステージ内で単調増加 | PBT |
| W6 | `stageOf` ∈ [1, 3]、`waveInStage` ∈ [1, 5] が任意の Wave 番号で成り立つ | PBT |
| W7 | **Encore**: Wave 16〜100 も W1〜W5 を満たす。ボスは 5 Wave ごとに Core → Prism → Overlord の順で巡り、`bossHpMult` は有限で 1 以上。同じボスは前回の来訪より必ず硬い。本編（1〜15）の `bossHpMult` は常に 1 | PBT + 列挙（〜Wave 200） |
| W8 | 1 Wave の敵数は敵プール（`MAX_ENEMIES`）を超えない | PBT |

## 4. 手動パルスと小さな規則（`sim/rules.ts`） — `tests/rules.prop.test.ts`, `tests/phase2.prop.test.ts`

| # | 不変条件 | 裏付け |
| --- | --- | --- |
| R1 | 判定窓は入れ子（SUPER ⊂ JUST ⊂ GOOD）で、通過点について対称。`NaN` / `Infinity` は MISS | PBT |
| R2 | **クールダウンは次のノードを奪わない**: まだ窓が閉じていない未消費ノードの全てについて、窓が未来に開くなら `readyAt < 開く時刻`、既に開いているなら即座に撃てる。`0 <= cooldown <= 基本値` | PBT + 修正（反例 1）+ 回帰テスト 5 件 |
| R3 | R2 は最速テンポ（`MIN_CYCLE_SEC / 3` 間隔）でも、オーディオオフセット ±100ms（判定時刻が発射時刻より前後する）でも成り立つ | PBT |
| R4 | 倍率の段は常に整数で `[0, steps]`。JUST +1 / GOOD 維持 / MISS −`missDrop`。`comboMult` は 0.1 刻みの値そのもの（`1, 1.1, …, 2`）で、何回繰り返しても誤差が溜まらない | PBT + 列挙 |
| R5 | STREAK は非負整数で、MISS で必ず 0 | PBT |
| R6 | `burstCharge ∈ [0, 1]`、待ち時間に対して単調、1周待てば 1 | PBT |
| R7 | **重なりの多い拍数比でバーストの総量が爆発しない**: 1周に k 回の同時着弾がある定常状態で、1周の charge の合計は `√k` 以下（`<= √MAX_BEATS = 3`） | PBT |
| R8 | 分裂直後の Mite は `graceSec` の間だけ無敵。他の敵は決して無敵にならない | PBT |
| R9 | 装甲: ダメージは 0 以上・元の値以下、貫通は装甲を無視。実効装甲は「自前と Siphon の貸与の厚い方」以下で 1 未満、Cadence Break 中は係数ぶん減り、係数 0 で 0。Cadence Break は与ダメージを増やすことしかしない | PBT |
| R10 | **移動**: どんな入力列・どのフレーム幅（0〜50ms）・どのタイミングのビートステップでも、コアは `ARENA.moveRadius` の外へ出ず、速さは `max(stepMaxSpeed, moveSpeed)` を超えない。ビートステップは位置を動かさず、方向キー無しでは何もしない。1 秒後には通常速度へ戻る | PBT |
| R11 | **収束リング**: 到達できる全テンポ（2.0〜3.2 秒）× 共鳴ノード 1〜3 個で、同時に必要なリングは `TIMING_GUIDE.maxRings` 以下 | PBT |
| R12 | **ボスは小節線で動く**: 行動間隔は整数サイクル（1 以上）で、追い詰められた状態（Twin Prism の残り 1 体、Overlord 第 2 形態）は通常より遅くならない。射程内に居続けるボスは、ちょうど周期ごとのダウンビートで行動する | PBT |
| R13 | **予兆なしに動かない**: 射程の出入りがどう起きても、行動の前には必ず予兆が出ている（`bossDownbeat` は未予告なら 1 に留まる）。行動間隔は設定された周期より短くならない | PBT（ゲーム側の使い方を写したモデル） |
| R14 | Twin Prism は 2 体が同じダウンビートで動かず、揃っている間は毎サイクルどちらかが動く（交互） | 列挙（ノード数 1〜3） |
| R15 | **COUNTER の境界**: 突進中は常に成立。それ以外は「反動中でない（`knock <= 1`）かつ コア接触まで `parryRange` 以内」のときだけ。近いほど不利にならない。COUNTER 直後（`parryKnock`）や被弾直後の反動中（`recoilKnock`）は成立しない＝連続 COUNTER で張り付けない | PBT + 境界値 |
| R16 | **グランドバースト**: どんな拍数比でも 1周にグランドは最大 2 回。分岐で増える雷撃は charge 加重で `2 × (grandForks − 1)` 以下。毎拍重なる等拍（n:n、n:n:n、n ≥ 3）は一度もグランドにならない。1周に 1 回だけ重なる比は必ずグランド | PBT + 列挙 |

**証明スケッチ（R16）**: グランドの条件は `charge >= 0.99`（待ち ≥ 0.98 周）か、3軌道同時かつ `charge >= 0.7`
（待ち ≥ 0.49 周）。1周の待ち時間の合計は 1 なので、待ち ≥ 0.49 周のバーストは高々 2 回。

**証明スケッチ（R2）**: 判定に使ったノードを `nearest = judgeTime + delta` とする。発射時刻 `now` に対し
`j = max(first, floor((now − good − nearest) / interval) + 1)` は「窓がまだ閉じていない最初の未消費ノード」の番号
（`first` は早すぎる MISS なら 0、それ以外は 1）。そのノードの窓が開く時刻を `opens` として
`cooldown = clamp(opens − margin − now, 0, base)`。`opens > now` なら `readyAt <= opens − margin < opens`、
`opens <= now`（窓の中で撃った）なら `cooldown = 0`。後続のノードはさらに `interval` 以上先なので同じ不等式が成り立つ。

**証明スケッチ（R7）**: charge は `√(待ち時間 / 1周)`（1 で頭打ち）。1周の待ち時間の合計は 1 なので、
コーシー・シュワルツより `Σ√w_i <= √(k · Σw_i) = √k`。

**証明スケッチ（R10）**: `moveStep` は速度を目標速度との凸結合で更新する（`|v| <= max(|v|, moveSpeed)`）。
位置が半径を超えたら円周へ射影し、外向き成分だけを取り除く（速さは増えない）。`beatStep` は速さを
`min(stepMaxSpeed, …)` に切る。よって速さの上限は帰納的に保たれ、位置は毎ステップ射影で半径内。

## 5. 見つかった反例と修正

テストを書いた時点で実際に落ちたもの。全て修正し、該当するものは回帰テストとして固定してある。

| # | 何が起きたか | 到達可能性 | 修正 |
| --- | --- | --- | --- |
| 1 | **クールダウンが次の JUST を奪う。** 旧実装 `max(0.05, min(base, upcoming − good − 0.02 − now))` では、ノードの 230ms 手前の MISS で `readyAt = now + 0.05`、GOOD 窓は `now + 0.01` に開く（40ms 撃てない）。ほかに、ポインタを押してから離すまでにノードが過ぎた場合と、最速テンポで遅い GOOD をタップ上限まで押し続けた場合も同様 | **実プレイで起きる** | `sim/rules.ts` の `pulseCooldown` に書き直し（R2 の式）。クールダウンは 0 になり得るので、`game.ts` のコアの充填表示は 0 除算を避ける。回帰テスト: `(3.2, 0.23, 0, 10)` ほか 4 件 |
| 2 | **警告のない場所から敵が出る。** パックの後尾が、セクターの `t1 = t + 0.6` を最大 0.26 秒過ぎてから出現（例: Wave 5 / seed 7 / t = 12.59 で点灯セクター無し） | **実プレイで起きる**（見た目の不整合） | `waves.ts`: `t1 = max(t + 0.6, そのフェーズ最後の出現 + 0.2)` |
| 3 | 軌道を無効→有効に約 1ns 以内で戻すと、同じ拍が 2 回発行される（位相の許容誤差 1e-9 と時刻の許容誤差の食い違い） | 実質到達不能（カード選択は人間の操作） | `updateConfig` の再開位置を「最後に発行した拍の時刻より後」になるまで進める |
| 4 | ルックアヘッドより長く止まった直後に遅いテンポへ変えると、期限切れの拍が同じ軌道の直前の拍より前の時刻で発行される | ゲームでは到達不能（タブ非表示は自動一時停止） | `scheduleUntil` / `scheduleResonanceUntil` で発行時刻を厳密増加にクランプ（`MIN_BEAT_GAP_SEC`） |
| 5 | **全カードが上限のときカード画面で進行不能。** `rollOffers` が `[]` を返すと `enterCards()` が選ぶものの無い `cards` フェーズに入る | 本編では起きないが **Encore で起きる**（上限まで 39 枚） | `enterCards()` は候補が無ければインターミッションを飛ばして次の Wave へ。ブラウザで確認済み（9:9:9・全上限で Wave 20 → 21） |
| 6 | **3軌道同時を無条件でグランドにすると放置が強くなる。** 5:5:5 は毎拍が3軌道同時で、狙いもタイミングも要らない雷撃が毎拍 2 倍になる。PBT ではなくボット計測で発見（無操作・最悪ビルドが Stage 2 ボスを撃破して Wave 11 に到達） | **実プレイで起きる**（Phase 1 の実装中に作り込んだもの） | `isGrandBurst`: 3軌道同時は charge ≥ 0.7 のときだけグランド。R16 として固定 |

Phase 2 で追加したテストは実装の反例を出さなかった。落ちたのはテスト側の期待の誤り 2 件だけ
（収束リングが 0 本の瞬間は正常 / 非正規化数のダメージは装甲で 0 に丸まる）。

## 6. テストで覆っていないもの

- `game.ts` の接着部分。ボスの予兆（R13）はゲーム側の呼び方を写したモデルで検証しており、`Game` そのものは
  動かしていない。実機ではヘッドレス Chrome で確認（Dissonance Core: 予兆 → 1 サイクル後のダウンビート
  （`cyclePos` 0.001〜0.006）で召喚、2 サイクル周期）。
- 描画と音。プレビューは「計算が本番と同じ関数・同じ値」（C5）までがテストで、見た目と後始末
  （`endPreview()` 後にゴースト・エフェクトが残らない）はブラウザで確認している。
- 音楽の聴感（和声の濁り、音量バランス）。コード進行は `config.ts` の `MUSIC` にあり、旋律の音は SFX と同じ
  D メジャー・ペンタトニック（D E F# A B）だけ、ベースの根音も D メジャーの音階内で組んであるが、
  耳での確認は別途必要。
- バランス（放置で勝てない等）。`CLAUDE.md`「バランスの指針」の 3 層をボットで測る。
