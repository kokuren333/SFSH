# design_skin — SFSH のドット絵デザイン「Circuit White」の正本（AMENDMENT 19、2026-11-30）

元は `sfmh/design/` の写し（SFMH 側のファイルは変えていない）。仕様は `harness_contracts/DESIGN_SPEC.md`、適用の記録は `harness_contracts/DESIGN_APPLY_SFSH_STATE.md`。

| もの | 場所 |
|---|---|
| 素材の格子（SFSH 版：ロゴは本の印＋「SFSH」、SFMH 固有の素材は外した） | `pixel/src/assets.py` |
| パレット 13 色・描画の道具 | `pixel/src/canvas.py` |
| CyberSprite で描いて書き出す | `pixel/src/build.py` → `pixel/png/`、`pixel/manifest.json`、`screens/contact_sheet.png` |
| レビューシート | `pixel/src/review.py gate <tag> <asset...>` → `screens/review/` |
| トークンとコントラスト検査（標準ライブラリだけ） | `tokens/tokens.json`、`tokens/check_contrast.py` → `tokens/tokens.css`・`tokens/contrast_report.md` |
| サイトのソースへ入れる | `install_site_assets.py`（pixel.css が参照する PNG と favicon.ico を `site/src/design/pixel/` に写し、sha256 の台帳を書く） |

サイトで使う CSS は `site/src/design/skin.css`（色）と `site/src/design/pixel.css`（素材の配線）が正本。トークンの値は `site/src/design/tokens.json` の `color` と `skin`（`harness/test/designSkin.test.ts` が本フォルダの tokens.json と一致することを確かめる）。

手順（素材を直すとき）:
1. `pixel/src/assets.py` の格子を直す（13 色の記号だけ。描画は CyberSprite、Pillow で描かない）。
2. `cd design_skin\pixel` → `..\..\..\CyberSprite\.venv\Scripts\python.exe src\build.py`（`export unverified: []` を確かめる）。
3. `python -I design_skin\install_site_assets.py`（sfsh のフォルダで）。
4. `sfsh design check`、`npm test`、ビルド → 公開。
