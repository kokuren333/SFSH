// Read-aloud (site/src/client/tts.ts): the pure sentence splitter, chunker and voice choice. The browser uses the
// same file (built to assets/client/tts.js); importing it here must not touch the DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkText, expectedMs, labelUtterance, missedMs, pickVoice, speakMs, speakable, splitSentenceRanges, splitSentences } from '../../site/src/client/tts.ts';

const split = (s: string) => splitSentences(s);

test('TTS split: Japanese terminators 。！？ and combos, closing brackets stay with the sentence', () => {
  assert.deepEqual(split('物語は朝に始まります。主人公は町を出ます。'), ['物語は朝に始まります。', '主人公は町を出ます。']);
  assert.deepEqual(split('本当に！？それは困ります！では、どうする？'), ['本当に！？', 'それは困ります！', 'では、どうする？']);
  assert.deepEqual(split('「行こう。」彼はそう決めました。'), ['「行こう。」', '彼はそう決めました。']);
  assert.deepEqual(split('答えは「はい！」でした。次に進みます。'), ['答えは「はい！」でした。', '次に進みます。']);
  assert.deepEqual(split('終わりです。。次です。'), ['終わりです。。', '次です。']);
  assert.deepEqual(split('そうなのか？！わからない。'), ['そうなのか？！', 'わからない。']);
  assert.deepEqual(split('最後の文には句点がない'), ['最後の文には句点がない']);
});

test('TTS split: terminators inside brackets and quotes do not split', () => {
  assert.deepEqual(split('彼女は「もう遅い。帰ろう。」と言いました。翌日になります。'), ['彼女は「もう遅い。帰ろう。」と言いました。', '翌日になります。']);
  assert.deepEqual(split('この語（造語です。後で説明します）は重要です。次の文です。'), ['この語（造語です。後で説明します）は重要です。', '次の文です。']);
  assert.deepEqual(split('題名は『夜。そして朝』です。以上です。'), ['題名は『夜。そして朝』です。', '以上です。']);
  assert.deepEqual(split('He said "Stop. Now." and left. Then it rained.'), ['He said "Stop. Now." and left.', 'Then it rained.']);
  assert.deepEqual(split('Use (see p. 3. or later) here. Done.'), ['Use (see p. 3. or later) here.', 'Done.']);
  assert.deepEqual(split('“First. Second.” Third.'), ['“First. Second.”', 'Third.']);
});

test('TTS split: an unmatched bracket never swallows the rest of the text', () => {
  assert.deepEqual(split('これは（閉じない括弧です。次の文です。'), ['これは（閉じない括弧です。', '次の文です。']);
  assert.deepEqual(split('閉じだけ」がある。次です。'), ['閉じだけ」がある。', '次です。']);
});

test('TTS split: decimals, numbers with units, list numbers and full-width digits are protected', () => {
  assert.deepEqual(split('人口は1.5倍になりました。平均は3.5です。'), ['人口は1.5倍になりました。', '平均は3.5です。']);
  assert.deepEqual(split('約３．５倍です。次です。'), ['約３．５倍です。', '次です。']);
  assert.deepEqual(split('Version 2.0 was released. It is fast.'), ['Version 2.0 was released.', 'It is fast.']);
  assert.deepEqual(split('1. Introduction comes first. Then more.'), ['1. Introduction comes first.', 'Then more.']);
});

test('TTS split: English abbreviations, initials and dotted acronyms', () => {
  assert.deepEqual(split('Mr. Smith met Dr. Jones. They talked.'), ['Mr. Smith met Dr. Jones.', 'They talked.']);
  assert.deepEqual(split('Bring fruit, e.g. apples, i.e. red ones. Thanks.'), ['Bring fruit, e.g. apples, i.e. red ones.', 'Thanks.']);
  assert.deepEqual(split('The U.S. Army moved. It was late.'), ['The U.S. Army moved.', 'It was late.']);
  assert.deepEqual(split('Apples, pears, etc. Then dinner.'), ['Apples, pears, etc.', 'Then dinner.']);
  assert.deepEqual(split('Cats vs. dogs is old. J. K. Rowling wrote it.'), ['Cats vs. dogs is old.', 'J. K. Rowling wrote it.']);
  assert.deepEqual(split('Yahoo!JAPAN is a site! Really?'), ['Yahoo!JAPAN is a site!', 'Really?']);
});

test('TTS split: ellipses do not end a sentence; a terminator after them does', () => {
  assert.deepEqual(split('彼は黙った……そして歩き出した。次です。'), ['彼は黙った……そして歩き出した。', '次です。']);
  assert.deepEqual(split('待って…。それから。'), ['待って…。', 'それから。']);
  assert.deepEqual(split('Wait... then go. Next.'), ['Wait... then go.', 'Next.']);
});

test('TTS split: URLs and e-mail-like tokens are not split; the period after them ends the sentence', () => {
  const url = 'https' + '://example.com/a.b/c.html';
  assert.deepEqual(split(`See ${url} for more. Next one.`), [`See ${url} for more.`, 'Next one.']);
  assert.deepEqual(split(`資料は ${url} にあります。次です。`), [`資料は ${url} にあります。`, '次です。']);
  assert.deepEqual(split(`Go to www.example.org. Then stop.`), ['Go to www.example.org.', 'Then stop.']);
  assert.deepEqual(split('Mail a.b' + '@example.com today. Bye.'), ['Mail a.b' + '@example.com today.', 'Bye.']);
});

test('TTS split: ranges point into the original text without surrounding whitespace; punctuation-only pieces merge', () => {
  const text = '  一つ目です。 \n 二つ目です。」  ';
  const ranges = splitSentenceRanges(text);
  assert.deepEqual(ranges.map(r => text.slice(r.start, r.end)), ['一つ目です。', '二つ目です。」']);
  assert.deepEqual(split('文です。」」'), ['文です。」」']);
  assert.deepEqual(split(''), []);
  assert.deepEqual(split('   '), []);
  assert.deepEqual(split('見出し\nの改行'), ['見出し の改行']);
});

test('TTS chunk: long sentences are cut at 、 or spaces under the limit; short ones stay whole', () => {
  assert.deepEqual(chunkText('短い文です。', 100), ['短い文です。']);
  const long = 'あ'.repeat(50) + '、' + 'い'.repeat(50) + '、' + 'う'.repeat(30) + '。';
  const chunks = chunkText(long, 80);
  assert.ok(chunks.every(c => Array.from(c).length <= 80), JSON.stringify(chunks));
  assert.equal(chunks.join(''), long);
  assert.ok(chunks[0]!.endsWith('、'));
  const hard = 'か'.repeat(250);
  assert.deepEqual(chunkText(hard, 100).map(c => c.length), [100, 100, 50]);
  const emoji = '😀'.repeat(120); // surrogate pairs are never cut in half
  assert.ok(chunkText(emoji, 100).every(c => !/[\uD800-\uDBFF]$/.test(c)));
});

test('TTS chunk: the default limit is 60 characters (Chrome network voices stop after ~15 s); soft breaks in the later part', () => {
  assert.deepEqual(chunkText('か'.repeat(150)).map(c => c.length), [60, 60, 30]);
  assert.deepEqual(chunkText('き'.repeat(60)), ['き'.repeat(60)]);
  // 、 at position 45 (inside the later 60 % of the window) is preferred over the hard cut at 60.
  const s = 'あ'.repeat(44) + '、' + 'い'.repeat(40) + '。';
  assert.deepEqual(chunkText(s), ['あ'.repeat(44) + '、', 'い'.repeat(40) + '。']);
  // A break in the first 40 % of the window is not used (no tiny first chunk).
  const early = 'う'.repeat(10) + '、' + 'え'.repeat(80);
  assert.equal(Array.from(chunkText(early)[0]!).length, 60);
  for (const c of chunkText('お'.repeat(30) + ' ' + 'か'.repeat(70) + '，' + 'き'.repeat(50))) assert.ok(Array.from(c).length <= 60, c);
});

test('TTS speakable: pieces with nothing to pronounce are not separate sentences or chunks', () => {
  assert.equal(speakable('「」'), false);
  assert.equal(speakable('……'), false);
  assert.equal(speakable('。。。'), false);
  assert.equal(speakable('！？'), false);
  assert.equal(speakable('あ'), true);
  assert.equal(speakable('漢'), true);
  assert.equal(speakable('3'), true);
  assert.equal(speakable('A.'), true);
  // Splitter: a wordless text has no sentence; a leading wordless piece joins the next sentence, a later one the previous.
  assert.deepEqual(split('「」'), []);
  assert.deepEqual(split('……'), []);
  assert.deepEqual(split('。。。'), []);
  assert.deepEqual(split('。。。次です。'), ['。。。次です。']);
  assert.deepEqual(split('前です。……'), ['前です。……']);
  assert.deepEqual(split('「」。本文です。'), ['「」。本文です。']);
  const text = ' ……。 文です。';
  assert.deepEqual(splitSentenceRanges(text).map(r => text.slice(r.start, r.end)), ['……。 文です。']);
  // Chunker: a wordless chunk is joined to its neighbour.
  assert.deepEqual(chunkText('あ'.repeat(60) + '…'.repeat(10), 60), ['あ'.repeat(60) + '…'.repeat(10)]);
  assert.deepEqual(chunkText('…'.repeat(60) + 'い'.repeat(10), 60), ['…'.repeat(60) + 'い'.repeat(10)]);
});

test('TTS watchdog time: max(4 s, chars / (6 × min(rate, 1.5)) × 2.5 + 3 s), never shorter than the reading time', () => {
  assert.equal(expectedMs('あ'), 4000);
  assert.equal(expectedMs('あ'.repeat(10)), 7167);
  assert.equal(expectedMs('あ'.repeat(60)), 28000);
  assert.equal(expectedMs('あ'.repeat(60), 2), 19667); // rate capped at 1.5
  assert.equal(expectedMs('あ'.repeat(60), 0.75), 36333);
  assert.equal(expectedMs('😀'.repeat(6)), expectedMs('あ'.repeat(6))); // characters, not UTF-16 units
  assert.equal(expectedMs('あ'.repeat(60), NaN), 28000);
  // Even a slow voice (4 characters per second at rate 1.0, the engine ignoring rates above 1) finishes in time.
  for (const rate of [0.75, 1, 1.25, 1.5, 2]) for (const n of [1, 5, 20, 60]) {
    const slowest = n / (4 * Math.min(rate, 1)) * 1000;
    assert.ok(expectedMs('あ'.repeat(n), rate) > slowest, `rate ${rate}, ${n} chars`);
  }
});

test('TTS highlight clock: chars / (7 × min(rate, 1.5)) s + 0.3 s, always well inside the watchdog time', () => {
  assert.equal(speakMs('あ'), 443);
  assert.equal(speakMs('あ'.repeat(10)), 1729);
  assert.equal(speakMs('あ'.repeat(60)), 8871);
  assert.equal(speakMs('あ'.repeat(60), 2), 6014); // rate capped at 1.5: slow rather than fast on clamping engines
  assert.equal(speakMs('あ'.repeat(60), 0.75), 11729);
  assert.equal(speakMs('あ'.repeat(60), NaN), 8871);
  assert.equal(speakMs('😀'.repeat(6)), speakMs('あ'.repeat(6))); // characters, not UTF-16 units
  // The clock moves the queue on before the per-utterance watchdog could fire (+ 0.7 s start latency on the first one).
  for (const rate of [0.5, 0.75, 1, 1.25, 1.5, 2, 3]) for (let n = 1; n <= 60; n++) {
    assert.ok(speakMs('あ'.repeat(n), rate) + 700 < expectedMs('あ'.repeat(n), rate) - 1000, `rate ${rate}, ${n} chars`);
  }
});

test('TTS voice: local ja voices before network ones, known good names inside each group, then exact ja-JP; null without Japanese', () => {
  const v = (name: string, lang: string, localService = false, def = false) => ({ name, lang, localService, default: def });
  // Chrome desktop: the network voice Google 日本語 loses to any local Japanese voice.
  assert.equal(pickVoice([v('Microsoft David', 'en-US', true, true), v('Microsoft Haruka', 'ja-JP', true), v('Google 日本語', 'ja-JP')])!.name, 'Microsoft Haruka');
  assert.equal(pickVoice([v('Google 日本語', 'ja-JP'), v('Kyoko', 'ja-JP', true), v('O-Ren', 'ja-JP', true)])!.name, 'Kyoko');
  assert.equal(pickVoice([v('Microsoft Haruka', 'ja-JP', true), v('Microsoft Nanami Online (Natural) - Japanese (Japan)', 'ja-JP')])!.name, 'Microsoft Haruka');
  // Inside the network group: Edge's Natural voices before Google 日本語; network voices are used when nothing local exists.
  assert.equal(pickVoice([v('Google 日本語', 'ja-JP'), v('Microsoft Nanami Online (Natural) - Japanese (Japan)', 'ja-JP')])!.name, 'Microsoft Nanami Online (Natural) - Japanese (Japan)');
  assert.equal(pickVoice([v('Google 日本語', 'ja-JP'), v('Samantha', 'en-US', true, true)])!.name, 'Google 日本語');
  // Inside the local group: Enhanced / Premium first, then Kyoko, …, Haruka before Ayumi.
  assert.equal(pickVoice([v('Kyoko', 'ja-JP', true), v('Kyoko (Enhanced)', 'ja-JP', true)])!.name, 'Kyoko (Enhanced)');
  assert.equal(pickVoice([v('Microsoft Ayumi', 'ja-JP', true), v('Microsoft Haruka', 'ja-JP', true)])!.name, 'Microsoft Haruka');
  // localService missing (unknown) counts as network.
  assert.equal(pickVoice([{ name: 'Google 日本語', lang: 'ja-JP' }, v('Unknown local', 'ja-JP', true)])!.name, 'Unknown local');
  assert.equal(pickVoice([v('Kyoko', 'ja_JP', true), v('Samantha', 'en-US', true, true)])!.name, 'Kyoko');
  assert.equal(pickVoice([v('Unknown A', 'ja', false), v('Unknown B', 'ja-JP', true)])!.name, 'Unknown B');
  assert.equal(pickVoice([v('Samantha', 'en-US', true, true)]), null);
  assert.equal(pickVoice([]), null);
});

test('TTS label: only the category name is spoken — marks dropped, the grade / meta part after the separator dropped', () => {
  assert.equal(labelUtterance('ハーネスの解釈'), 'ハーネスの解釈');
  assert.equal(labelUtterance('著者の主張 · 根拠の信頼度 A'), '著者の主張');
  assert.equal(labelUtterance('出典で確認した事実 · 根拠の信頼度 B'), '出典で確認した事実');
  assert.equal(labelUtterance('◆ 独自分析'), '独自分析');
  assert.equal(labelUtterance('■ 確定設定 · 信頼度 C'), '確定設定');
  assert.equal(labelUtterance('  確定設定、独自分析  '), '確定設定、独自分析');
  assert.equal(labelUtterance('認識区分・信頼度'), '認識区分・信頼度'); // 中黒 is part of words, not a separator
  assert.equal(labelUtterance('Author claim | grade A'), 'Author claim');
  assert.equal(labelUtterance('Fact - grade A'), 'Fact');
  assert.equal(labelUtterance('■ '), '');
});

test('TTS highlight fallback after events: speakMs × 2.5 + 1.5 s, only for a lost event, still before the watchdog', () => {
  assert.equal(missedMs('あ'.repeat(2)), 2965);
  assert.equal(missedMs('あ'.repeat(10)), 5823);
  assert.equal(missedMs('あ'.repeat(60)), 23678);
  assert.equal(missedMs('あ'.repeat(60), 2), 16535); // rate capped at 1.5
  for (const rate of [0.5, 0.75, 1, 1.25, 1.5, 2, 3]) for (let n = 1; n <= 60; n++) {
    const t = 'あ'.repeat(n);
    assert.ok(missedMs(t, rate) < expectedMs(t, rate) - 800, `before the watchdog: rate ${rate}, ${n} chars`);
    // A slow voice (3 characters per second at the requested rate, capped like the engine) never trips it.
    assert.ok(missedMs(t, rate) > n / (3 * Math.min(rate, 1.5)) * 1000, `slow voice: rate ${rate}, ${n} chars`);
  }
});
