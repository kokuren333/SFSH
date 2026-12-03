# A20 数式の境界とビルド

執筆時は必要な式だけを LaTeX で書く。インラインは `$...$`、ディスプレイは
`$$...$$`。公開情報に基づく説明に必要な式を対象とし、原典の式は転載しない。
この指示は `harness/src/gen/writingFragments.ts` のプロンプト合成と、断片を使わない
S3 の共通執筆規則に渡す。writing_skills の正本・`.claude/skills` の写しは変更しない。

`site/src/math-spans.ts` は KaTeX・DOM に依存しない共有 API。

- `extractMathSpans(markdown)` は `{start, end, contentStart, contentEnd, tex, display}` の
  配列を返す。位置は元の文字列の UTF-16 オフセット。start は区切りを含み、end は排他的。
  かな生成側は末尾のスパンから読み下し文に置換すると、元のオフセットを維持できる。
- `mapOutsideMath(text, transform)` は数式以外だけを整形する。
- `maskMath(text, fill)` は検査用の同じ長さのマスクを返す。元データには書き戻さない。
- `sameMath(before, after)` は本文だけの修正で数式の追加・変更・削除がないか確認する。

区切りは次の保守的な規則で判定する。

- 奇数個のバックスラッシュに続くドル記号はリテラル。通貨には `\$` を使う。
- インラインは区切りの内側に先頭・末尾の空白を置かず、改行しない。
  直後が数字のドル記号は閉じ区切りにしない。数字・桁区切り・小数点だけの式
  （例 `$5$`、`$1,000$`）は通貨として扱う。数値だけを示す場合は通常の本文に書く。
- 最初の同じ長さの閉じ区切りを判定し、不適格ならその組を数式にしない。
  インラインの先頭に句読点を置かない。3 個以上連続するドルはリテラル。
- Markdown のバックチックコードスパンとコードフェンス内は対象外。
  閉じていない区切りも本文として残す。ディスプレイ内は改行・空白を許す。

compose は原文を保持する。HTML の本文・見出し・クイズをエスケープする境界で
`mathText` が数式だけを KaTeX に渡す。一般の Markdown 変換や HTML の解釈は行わない。
`trust:false`・`throwOnError:false` で HTML 注入を許さず、不正な式は原文表示にする。
HTML + MathML を出力し、ブラウザ用 KaTeX JS は同梱しない。

数式のあるページだけ専用 CSS を読み、サイトに数式があるときだけ依存パッケージから
CSS・woff2・LICENSE をコピーする。CSS のフォント参照は woff2 に絞る。
既存の Circuit White CSS・トークンは変更しない。A-2 は専用 CSS 内の
`fonts/KaTeX_*.woff2` だけを許可し、外部 URL や他の CSS の URL は従来どおり検査する。

検証は `node --test harness/test/math.test.ts`。Markdown フィクスチャを compose と
権限制限つきサイトビルドに通し、検査・整形・CSS・フォント同梱も確認する。
ブラウザ試験を再現するときは次の環境変数を使う（出力先は一時ディレクトリ）。

```sh
SFSH_MATH_TEST_ROOT=/tmp/a20-math-sample node --test harness/test/math.test.ts
SFSH_BROWSER_DIST=/tmp/a20-math-sample/dist \
SFSH_BROWSER_WORKS=/tmp/a20-math-sample/works \
SFSH_MATH_PAGE=/works/novel-akari-2020/ \
SFSH_MATH_SCREENSHOT=/tmp/math-sample.png \
npm run test:browser -- math.spec.ts
```

Chromium を JavaScript 無効で起動し、フォント読み込み、数式の寸法、390px 幅の
ページ横はみ出し、外部リクエストがないことを検査し、1280px 幅のスクリーンショットを保存する。

## P1 かな読み上げとの統合

- かなプロンプトと `data-tts-source` は `extractMathSpans` を使い、通貨・エスケープ・コードの境界を共通化する。
- 数式を含む本文は `data-tts-source` に原文を保持し、KaTeX 変換後もその原文でかなを照合する。
- かな欠落・原文不一致時は描画後の周囲の本文を読み、`.katex` / `.katex-error` 全体を読み飛ばす。MathML・表示HTML・エラー時の生LaTeXを二重読みしない。
- かなデータが無い場合は `data-tts-kana` を出さず、既存の数式なしHTMLとバイト単位で一致させる。
- ブラウザ試験は数式フィクスチャを自動ビルドする。`math.spec.ts` と `tts.spec.ts` で静的描画、かな再生、本文フォールバックを確認する。
