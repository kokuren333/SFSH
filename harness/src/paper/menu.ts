/** Independent paper modules; no specialist module IDs or routing. */
export const PAPER_MENU = [
  {module:'P01',type:'ResearchDesign',label:'研究デザイン',slug:'research-design',guide:'研究の問いとデザイン（RCT・コホート・実験・理論等）。方法の要点と比較対象'},
  {module:'P02',type:'Participants',label:'対象とサンプル数',slug:'participants',guide:'対象集団・データセット、n、選択/除外・解析集団。数値は原表記のまま'},
  {module:'P03',type:'PaperResult',label:'主要な結果',slug:'results',guide:'主要評価項目・効果量・信頼区間・p値。換算・丸めなし。単一論文の結果は著者の報告であり裏取り済みにしない'},
  {module:'P04',type:'Statistics',label:'統計手法',slug:'statistics',guide:'検定・モデル・交絡・多重性への対処。理論なら証明・評価の手法。未確認は補わない'},
  {module:'P05',type:'PaperLimit',label:'限界とバイアス',slug:'limitations',guide:'著者申告の限界と外部批判の双方。外部批判は実在出典・批判者の帰属を保持'},
  {module:'P06',type:'AuthorConclusion',label:'著者の結論',slug:'conclusions',guide:'結論と主張の強さ。適用範囲・結果と推論を区別しauthor_claimとする'},
  {module:'P07',type:'IMRaDIssue',label:'IMRaD 論点マップ',slug:'imrad',guide:'背景・目的・方法・結果・考察・限界の各論点をsectionに置く。公開要旨・OA本文から再構成、未確認の答えを補わない'},
  {module:'P08',type:'ResearchPosition',label:'研究の位置づけ',slug:'research-position',guide:'先行研究→本論文の新規性→後続の受容・追試・批判・発展。引用関係だけで支持を推定しない。次に読む論文を継承・対立・追試等の理由つきで推薦。グラフ未同定なら通常調査の出典と不足を明示'},
] as const;
export const PAPER_QUESTIONS=['何についての論文か','先行研究と比べて何が新しいか','技術・方法のポイントは何か','どうやって有効性を検証したか','議論はあるか（限界・課題）','次に読むべき論文は何か'] as const;
