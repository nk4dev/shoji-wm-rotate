# Setup Guide: ShojiWM 回転時のタッチ座標対応

このドキュメントでは、`shoji-wm-rotate` と ShojiWM コンポジタ本体を連携させて、画面回転（90° / 180° / 270° および `flipped` 系）時の `wl_touch` タッチ座標を正しくマッピングする手順をまとめます。

> [!NOTE]
> `anti-webui-wayland` 側の `wl_touch` 受信処理は変更しません。タッチ座標の回転変換はコンポジタ（ShojiWM）側の責務として処理します。

---

## 1. `shoji-wm-rotate` のビルドとテスト

```bash
cd /path/to/shojiwm-rotate
npm run build
npm test
```

ShojiWM 設定ディレクトリ（例: `~/.config/shojiwm`）へ反映する場合：

```bash
cd ~/.config/shojiwm
SHOJI_ROTATE_SKIP_OSK_CHECK=1 npm install /path/to/shojiwm-rotate
```

またはビルド済み成果物を直接コピーします：

```bash
mkdir -p ~/.local/lib/node_modules/shoji-wm-rotate
cp -r dist scripts package.json README.md LICENSE ~/.local/lib/node_modules/shoji-wm-rotate/
```

---

## 2. `shoji-wm-rotate` が提供するタッチ座標変換 API

`shoji-wm-rotate`（および `shoji-wm-rotate/touch`）では、Wayland（`wl_output::Transform`）・ShojiWM（`OutputTransform`）・Smithay（`Transform`）の反時計回り基準に準拠した変換 API を提供しています。

- `normalizeOutputTransform(transform)`: `'normal' | '90' | 'rotate-90' | '_90' | 'Flipped90'` などを正規化
- `transformTouchForOutput(u, v, transform, adjustment?)`: 正規化タッチ座標 `(u, v) ∈ [0, 1]` を出力 Transform に合わせて変換
  - `normal`: `(u, v)`
  - `90` / `_90` / `rotate-90`: `(v, 1 - u)`
  - `180` / `_180` / `rotate-180`: `(1 - u, 1 - v)`
  - `270` / `_270` / `rotate-270`: `(1 - v, u)`
  - `flipped`: `(1 - u, v)`
  - `flipped-90`: `(v, u)`
  - `flipped-180`: `(u, 1 - v)`
  - `flipped-270`: `(1 - v, 1 - u)`
- `mapTouchToOutput(u, v, target)`: 出力の論理ジオメトリ（`width`, `height`, 任意の `x`, `y`）へマッピング
- `createOutputTouchMapper()`: 出力ごとの Transform・ジオメトリとタッチデバイス ID の紐付けを動的に管理

### `~/.config/shojiwm/src/index.tsx` での利用例

```ts
import {
  createDisplayRotateExtension,
  createOutputTouchMapper,
  type WaylandTransform,
} from '../node_modules/shoji-wm-rotate/dist/index.js';
import type { OutputTransform } from 'shoji_wm/types';

const TO_OUTPUT_TRANSFORM: Record<WaylandTransform, OutputTransform> = {
  normal: 'normal',
  '90': 'rotate-90',
  '180': 'rotate-180',
  '270': 'rotate-270',
};

const touchMapper = createOutputTouchMapper();
touchMapper.setOutput('eDP-1', {
  transform: 'normal',
  width: 1920,
  height: 1080,
});
touchMapper.bindDevice('ELAN9008:00 04F3:2C82', 'eDP-1');
```

> [!WARNING]
> **二重回転に注意してください。**
> ShojiWM 本体が `wl_touch` 座標をネイティブに変換している環境では、`applyTouchUdevCalibration()` による `LIBINPUT_CALIBRATION_MATRIX` 適用を有効にすると二重に回転して座標がズレます。

---

## 3. ShojiWM コンポジタ本体側の確認・修正ポイント

ShojiWM 本体（`src/shojiwm_lib/src/input.rs`）では、`ShojiWM::touch_location` が `touch_target_bounds_and_transform()` で対象出力の `current_transform()` を取得し、`ShojiWM::transform_normalized_touch_point` で正規化座標 `(u, v)` を変換しています。

`smithay::utils::Transform` は反時計回り基準であるため、各アームが以下の式になっていることを確認してください：

```rust
match transform {
    Transform::Normal => (u, v),
    Transform::_90 => (v, 1.0 - u),
    Transform::_180 => (1.0 - u, 1.0 - v),
    Transform::_270 => (1.0 - v, u),
    Transform::Flipped => (1.0 - u, v),
    Transform::Flipped90 => (v, u),
    Transform::Flipped180 => (u, 1.0 - v),
    Transform::Flipped270 => (1.0 - v, 1.0 - u),
}
```

### ビルド・テスト（ShojiWM 側）

```bash
cd /home/nknighta/ShojiWM
cargo test -p shojiwm_lib touch_transform_tests
```

コンポジタ本体を再ビルドしてセッションへ反映したあと、実機確認を行ってください。

---

## 4. タッチパネル自体が物理的に反転している場合の恒久対策（udev）

実機（例: `ELAN9008:00 04F3:2C82`）によっては、回転なし（`normal`）の状態でもハードウェア／`evdev` レベルで座標が反転している場合があります（例: 上下のみ反転、または上下左右とも 180° 逆向き）。

> [!NOTE]
> `/etc/udev/rules.d/` への書き込みと `udevadm` の再読み込みには root 権限（`sudo`）が必要なため、`shoji-wm-rotate` の回転実行時に自動適用することはできません。以下のコマンドを **初回セットアップ時に 1 回だけ** 実行してください（再起動・再ログイン後も永続化されます）。

### 1) 物理反転の補正ルールを作成して適用する

同梱スクリプトを使う場合（推奨・コピペ崩れ防止）：

```bash
# 上下・左右とも反転（180° 逆向き）の場合
sudo bash scripts/setup-elan-invert-y-udev.sh --invert-xy

# 上下のみ反転している場合
sudo bash scripts/setup-elan-invert-y-udev.sh --invert-y

# 左右のみ反転している場合
sudo bash scripts/setup-elan-invert-y-udev.sh --invert-x
```

スクリプトはルール書き込み後、自動で `udevadm control --reload-rules` と `remove`/`add` トリガーを実行し、`LIBINPUT_CALIBRATION_MATRIX` がタッチスクリーンデバイスに付与されたかを表示します。

手動でコマンドを実行する場合（I2C HID デバイスのため `ATTRS{idVendor}` ではなく `ATTRS{id/vendor}` / `ATTRS{id/product}` を使用します）：

```bash
echo 'ACTION=="add|change", KERNEL=="event*", ENV{ID_INPUT_TOUCHSCREEN}=="1", ATTRS{id/vendor}=="04f3", ATTRS{id/product}=="2c82", ENV{LIBINPUT_CALIBRATION_MATRIX}="-1 0 1 0 -1 1"' | sudo tee /etc/udev/rules.d/99-elan-touch-invert-y.rules
sudo udevadm control --reload-rules
sudo udevadm trigger --subsystem-match=input --action=remove
sudo udevadm trigger --subsystem-match=input --action=add
```

- `ENV{ID_INPUT_TOUCHSCREEN}=="1"` を指定しているため、同じ USB/I2C ID を持つスタイラス（`Stylus`）側には影響しません。
- `udevadm trigger` 後にコンポジタが変更を拾わない場合は、一度ログアウト／再ログインしてください。
- 別機種のタッチパネルを使う場合は、`udevadm info -q property -n /dev/input/eventX` や `/proc/bus/input/devices` 等で `id/vendor` / `id/product` を確認して書き換えてください。

### 2) 解除したい場合

```bash
sudo rm -f /etc/udev/rules.d/99-elan-touch-invert-y.rules
sudo udevadm control --reload-rules
sudo udevadm trigger --subsystem-match=input --action=remove
sudo udevadm trigger --subsystem-match=input --action=add
```

---

## 5. 実機での動作確認・キャリブレーションツール・トラブルシューティング

### 1) 目視デバッグビジュアライザ（`npm run debug:touch`）

画面上のどこにタッチ／ポインタ／スタイラスが反応しているかを GTK 4 オーバーレイでリアルタイムに目視確認できます：

```bash
npm run debug:touch
```

- **オプション**:
  - `--windowed`: フルスクリーンではなく 1280×720 ウィンドウで起動
  - `--print-all`: ドラッグ／移動イベントも含めて標準出力へ連続ログ出力
- **画面の見方**:
  - 上半分（青・`TOP`）と下半分（オレンジ・`BOTTOM`）、四隅・中央のターゲットが表示されます。
  - 色分け: **シアン = タッチ**, **緑 = スタイラス**, **マゼンタ = ポインタ**。
  - タップした位置に番号付きマーカー（直近 30 点）とピクセル座標 `(x, y)`・正規化座標 `(u, v)` が残り、標準出力にも 1 行ずつ記録されます。
- **キー操作**: `Esc` / `Q` で終了、`C` / `Space` でマーカークリア、`F` でフルスクリーン切り替え。

### 2) キャリブレーション／デバイス検証ツール（`npm run verify:touch`）

デバイスのイベント番号や行列の確認には検証 CLI を使用します：

```bash
npm run verify:touch -- --probe       # 入力デバイス・IIOセンサー・OSKを検出
npm run verify:touch -- --matrix-all  # 0/90/180/270° の行列・四隅・udev例を表示
npm run verify:touch                  # 対話メニューを起動
```

> [!WARNING]
> ShojiWM 本体が回転時の `wl_touch` 座標変換を行っている場合、`verify:touch --apply-udev` 等で回転用の `LIBINPUT_CALIBRATION_MATRIX` を追加適用すると二重回転になります。恒久的な udev ルールは「`normal` 状態で物理的に反転しているパネルの補正」のみに使用してください。

### 3) タッチ位置がずれる・反転する場合のトラブルシューティング手順

1. **目視でずれ方を確認する**
   `npm run debug:touch` を起動して四隅（特に `TOP-LEFT` と `TOP-RIGHT`）をタップし、どの軸が反転しているかを確認します（上下のみ逆 / 左右のみ逆 / 180° 逆）。
2. **`udev` の現在の適用状況を確認する**
   `verify:touch -- --probe` で確認したタッチデバイスのパス（例: `/dev/input/event8`）に対して以下を実行し、意図しない `LIBINPUT_CALIBRATION_MATRIX` が残っていないか確認します：
   ```bash
   ls -la /etc/udev/rules.d/ /run/udev/rules.d/
   udevadm info -q property -n /dev/input/event8 | grep -E "CALIBRATION|ID_INPUT"
   ```
   - I2C HID デバイスでは `ATTRS{idVendor}` が存在せずルールが無視されることがあるため、`ATTRS{id/vendor}` / `ATTRS{id/product}` が使われているか確認してください。
3. **カーネル生座標（`evdev`）を確認して原因を切り分ける**
   ```bash
   sudo evtest /dev/input/event8
   ```
   画面の**左上**をタップし、`ABS_MT_POSITION_X` / `ABS_MT_POSITION_Y` の値が `Min (0)` 側か `Max` 側かを確認します：
   - **左上で `X ≈ 0, Y ≈ 0`**: ハードウェアは正常。`udev` の古い設定または ShojiWM コンポジタ側の座標変換を確認してください。
   - **左上で `Y ≈ Max`（上下逆）や `X ≈ Max, Y ≈ Max`（180° 逆）**: パネルの物理出力自体が反転しているため、セクション 4 の `setup-elan-invert-y-udev.sh`（`--invert-y` または `--invert-xy`）で補正してください。

### 4) 回転テスト

実機 2-in-1 端末での確認手順は [verification-checklist.md](./verification-checklist.md) を参照してください。
`wlr-randr --output eDP-1 --transform 90`（および `180` / `270`）で回転させた状態で `npm run debug:touch` 上の四隅をタップし、ヒット位置と指の位置が一致することを確認します。
