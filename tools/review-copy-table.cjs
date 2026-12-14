#!/usr/bin/env node
/**
 * Writes docs/year-review-copy.md: every sentence of the year review (template, exact trigger, a real rendered
 * example) and every rule behind them. Examples come from rendering synthetic personas in headless Chromium.
 *
 *   CHROME_BIN=/usr/bin/chromium node tools/review-copy-table.cjs
 */
const { fs, path, root, startServer, startChrome, openTab } = require('../tests/browser-harness.cjs');
const { PERSONAS } = require('../tests/helpers/review-personas.cjs');

// [section title, [[key, trigger], ...]]
const SECTIONS = [
  ['統計中心入口', [
    ['entry.title', '固定標題'],
    ['entry.generate', '這台裝置沒有存過回顧，且 2026 年（1/1 到今天）至少有一筆參加數或持有數 > 0 的紀錄'],
    ['entry.replay', '這台裝置存過回顧'],
    ['entry.regenerate', '這台裝置存過回顧（小字按鈕）'],
    ['entry.empty', '沒存過回顧，且 2026 年一筆都沒有；按鈕停用'],
    ['entry.error', '回顧程式載入失敗'],
    ['entry.shareHint', '統計中心回顧入口下方，說明分享圖預設不顯示張數'],
  ]],
  ['封面', [
    ['cover.title', '固定。封面只在站內看，不存圖；按鈕改為「去分享卡」'], ['cover.hiddenTitle', '隱藏張數開（預設）時，大數字位置改放這句，不印總數'], ['cover.totals', '固定'], ['cover.start', '固定'],
  ]],
  ['今年的戰役', [
    ['campaigns.title', '固定。整頁顯示條件：有 ≥1 場'], ['campaigns.subtitle', '固定'],
    ['campaigns.gap', '只標一次：兩場之間沉潛天數最長的那段，且 ≥14 天（剛好 14 算）'],
    ['campaigns.more', '場次卡放不下一頁（約超過 8–9 場）時，收掉張數最少的幾場'],
  ]],
  ['推しレース', [
    ['race.title', '固定。整頁顯示條件：≥2 位成員且 ≥2 個活動日'], ['race.subtitle', '固定'],
    ['race.gap', '動畫中只標全年度最長的一段無紀錄空窗，且空窗 ≥30 天；天數不含有紀錄的頭尾活動日'],
    ['race.sprint', '至少 3 個活動日；進入最後兩個活動日前，以第一、二名累計差距 ÷ 第一名 ≤15%（含）才標；少於 3 日不標（長空窗標籤優先）'],
    ['race.label', '給螢幕閱讀器的說明，畫面看不到'],
    ['share.raceTitle', '存圖與影片的標題；主詞是我'], ['share.raceSubtitle', '存圖與影片的副標'],
    ['share.routeTie', '存圖、影片結尾與修羅場卡：第一名同分時，不點名其中一位'],
    ['share.raceEnding', '存圖與影片結尾：第一名只有一位時'],
  ]],
  ['結語（推しレース定格、存圖、影片、修羅場頁底部）', [
    ['verdict.close', '差距 =（第一 − 第二）÷ 第一。0 < 差距 ≤15%（剛好 15% 算）'],
    ['verdict.early', '15% < 差距 < 35%，且前兩名最後一次換領先發生在前 2/3 的活動日（或從沒換過）'],
    ['verdict.late', '15% < 差距 < 35%，且前兩名最後一次換領先落在後 1/3 的活動日'],
    ['verdict.wide', '差距 ≥35%（剛好 35% 算），或全年只有一位成員'],
    ['verdict.tieTwo', '前兩名同數，且第三名較少'],
    ['verdict.tieMany', '剛好 3 人同為最高'],
    ['verdict.tieOverflow', '≥4 人同為最高；上台只列 3 人，句尾明寫其餘同分人數'],
    ['verdict.plain', '冠軍總數 <20；平述，不使用戲劇句'],
  ]],
  ['今年的修羅場', [
    ['duel.title', '固定。整頁顯示條件：沒觸發單推頁、≥2 位成員、≥2 個活動日。這一頁只在站內，不存圖；存圖用下面的「修羅場分享卡」'], ['duel.rank', '每人。同數同名次（1、1、3）'],
    ['duel.styleLead', '打法標籤，見判定公式「打法分型」'], ['duel.styleComeback', '同上'], ['duel.styleBurst', '同上'], ['duel.styleFull', '出現 100% 活動日'], ['duel.styleSteady', '出現 ≥85% 且未滿 100% 活動日'],
    ['duel.proofLead', '一路領先型的佐證'], ['duel.proofComeback', '逆轉型的佐證'], ['duel.proofBurst', '爆發型的佐證'],
    ['duel.proofSteadyFull', '全勤型佐證'], ['duel.proofSteady', '安定型佐證'],
    ['duel.deficitHidden', '隱藏張數時取代落後差距那句：只講日期和誰，不帶數字'], ['duel.swingHidden', '隱藏張數時取代轉捩點那句：只講日期和誰'], ['duel.overtakeHidden', '隱藏張數時取代超車那句：只講日期和誰，不帶比分'],
    ['duel.deficit', '關鍵時刻 1：冠軍曾經落後（前兩名不同數時才有）'], ['duel.deficitValue', '同上；取落後最多的那天，同樣多取最早'],
    ['duel.alwaysAhead', '冠軍從沒落後，且每天都單獨第一'], ['duel.neverBehind', '冠軍從沒落後，但有幾天和別人同數'],
    ['duel.neverBehindValue', '上兩種情況的內文'],
    ['duel.swing', '關鍵時刻 2：冠軍當天比其他人最高者多出最多的一天（要多出 >0）'], ['duel.swingValue', '三人版'], ['duel.swingValueTwo', '兩人版'],
    ['duel.overtake', '關鍵時刻 3：固定'], ['duel.overtakeValue', '有換過領先：取最後一次'],
    ['duel.noOvertake', '領先者從沒換過'], ['duel.neverAlone', '從頭到尾沒有任何一天有人單獨領先'],
    ['duel.rowDays', '對照表'], ['duel.rowParts', '對照表'], ['duel.rowBestDay', '對照表'], ['duel.rowBestPart', '對照表'],
    ['duel.rowWins', '對照表。三人中當天單獨最高者得一天，並列不算'], ['duel.days', '天數格'], ['duel.none', '沒有部別或日期資料時代替 0'],
  ]],
  ['至高無上的單推（取代修羅場頁）', [
    ['supreme.title', '全年 ≥30 且（只有一位成員，或冠軍佔比 ≥90%）。剛好 30、剛好 90% 都算。分享卡也會帶這個稱號'],
    ['supreme.purity', '固定。數字無條件捨去，只有真的全部是她才寫 100%'], ['supreme.total', '固定'], ['supreme.parts', '固定'], ['supreme.bestDay', '固定'],
    ['supreme.present', '固定'], ['supreme.presentValue', '固定'],
    ['supreme.pure', '佔比 100%'], ['supreme.stray', '佔比 90% 以上但不到 100%'],
  ]],
  ['跑步達人（站內，不存圖；拆成「趕場王／一日最多人／一日最多部」三頁，各自一個重點）', [
    
    ['runner.busiest', '單日換隊列次數 ≥6（剛好 6 算）才封「趕場王」'], ['runner.queueChanges', '未達 6 次時，趕場格改顯示「部內換隊列」'],
    ['runner.mostPeople', '單日人數 ≥2'], ['runner.mostParts', '單日部數 ≥2'],
    ['runner.switches', '趕場格的大數字'], ['runner.people', '人數格的大數字'], ['runner.parts', '部數格的大數字'],
    ['runner.when', '日期'],
    ['runner.partGroup', '趕場王名單的分組標籤：成員歸在她第一個出現的部'], 
    
    ['common.listJoin', '名單中人名之間的頓號'], ['common.partJoin', '部次之間的間隔點'], ['common.partRange', '連續部次的寫法（3 部以上連續時用）'], ['runner.venue', '場地，使用卡片全寬避免長場地名被截斷'],
  ]],
  ['同一部、同一人（站內，不存圖；拆成「同部最多人／同部單人最多／同一人一日最多部」三頁）', [
    
    ['focus.mostPeopleInPart', '同一部人數 ≥2'], ['focus.longestCombo', '單部單人 ≥3'], ['focus.mostPartsOnePerson', '同一人一天部數 ≥2'],
    ['focus.people', '大數字'], ['focus.combo', '大數字'], 
    ['focus.whenPart', '同部最多人、同部單人最多的日期部別'],
    ['focus.partsTotal', '同一人一日最多部：每位達成者一行，只寫「共幾部」'], ['focus.alsoSame', '同部單人最多：同一天同分並列的其他人（部次），只列事實'], ['focus.alsoOther', '同部單人最多：其他日子同分的人（日期與部次），只列事實'], 
  ]],
  ['今年的變化（站內，不存圖）', [
    ['change.title', '固定。整頁顯示條件：≥2 位成員、上下半年都有紀錄，且有「增加最多」'],
    ['change.subtitle', '固定'], ['change.riser', '某成員下半年（7/1 起）比上半年多 ≥max(10, 全年總量 5%)；取增加最多的一位'],
    ['change.delta', '同上；隱藏張數關閉時顯示實際數字'],
    ['change.deltaShare', '隱藏張數開（預設）且全年 ≥30：上下半年各佔全年的整數百分比'], ['change.deltaPlain', '隱藏張數開且全年 <30：只說下半年比上半年多，不寫數字'],
  ]],
  ['はじめまして（初見卡，存圖）', [
    ['newface.title', '固定。整卡顯示條件：至少 1 位成員是「初見」：資料裡有 2026 以前的紀錄時＝2026 以前沒見過；沒有 2026 以前的紀錄時＝今年第一個活動日之後才出現'],
    ['newface.subtitle', '資料裡有 2026 以前的紀錄'], ['newface.subtitleFirstSeen', '資料裡沒有 2026 以前的紀錄：只說「紀錄裡第一次出現」，不說「今年新認識」'],
    ['newface.month', '該成員第一個有活動日期的月份；只有匯入日而沒有活動日期的成員不寫月份。最多 6 位，其餘「還有 N 人」'],
  ]],
  ['簽名收藏（站內看清單；存圖是單件寶物卡）', [
    ['signs.title', '固定。整頁顯示條件：全年中選 ≥1'], ['signs.subtitle', '固定'],
    ['signs.wins', '簽名收藏每一列只有頭像、人名和這句：該筆的中選個數，×1 也寫；日期與類型不在清單上（寶物卡才有）；隱藏張數時照樣顯示'], ['signs.date', '日期寫成「3月7日」，不再用容易被當成分數的 3/7'],
    ['signs.more', '合併後列數超過 12 時顯示前 11 列，其餘加總中選個數'],
    ['signs.unnamed', '中選的券看不出是哪一種簽名時的種類名'],
    ['treasure.title', '寶物卡標題；一次只存一個人（選單選的那一個人），不做牆'], ['treasure.date', '寶物卡日期（○月○日；同一人只有一個日期時）'], ['treasure.span', '寶物卡日期區間（同一人有多個日期時）'], ['treasure.wins', '寶物卡上的中選個數（該人全年累計）'],
    ['treasure.pick', '簽名收藏頁下方的選單標籤'], ['treasure.all', '選單預設：看全部清單，存圖鈕存整張簽名收藏圖'], ['treasure.option', '選單每一項：人名・中選個數'],
  ]],
  ['問答卡（存圖）', [
    ['qa.title', '固定。整卡顯示條件：能算出的問答 ≥4 題（最多 5 題，依序：幾天、幾位、最常去誰、簽名、額外抽選、幾場、沉潛）'],
    ['qa.markQ', '固定'], ['qa.markA', '固定'],
    ['qa.qDays', '有活動日期的天數 ≥1'], ['qa.aDays', '同上'], ['qa.qPeople', '見過的成員 ≥1'], ['qa.aPeople', '同上'],
    ['qa.qTop', '固定（第一名成員）'], ['qa.aTop', '藏張數且全年 <30，或名字後沒有數字可寫時'],
    ['qa.aTopShare', '藏張數且全年 ≥30：佔全年的整數百分比'], ['qa.aTopCount', '本人取消「分享時隱藏張數」後'],
    ['qa.qSigns', '全年中選 ≥1'], ['qa.aSigns', '同上；簽名個數'],
    ['qa.qDraws', '額外抽選中選 ≥1'], ['qa.aDraws', '同上'],
    ['qa.qVisits', '現場數（不同日期×部）與活動天數不同時'], ['qa.aVisits', '同上'],
    ['qa.qGap', '有「沉潛」空窗（≥14 天）'], ['qa.aGap', '最長那段的天數'],
  ]],
  ['我的推し（前三名，存圖）', [
    ['best.title', '固定（只寫「我的推し」，不帶數字）。整卡顯示條件：≥2 位成員；顯示前 3 位（不足 3 位就顯示幾位），頁內 No.1／No.2／No.3 照舊'],
    ['best.rank', '同數同名次（1、1、3）'], ['best.share', '藏張數且全年 ≥30：佔全年的整數百分比；<30 不寫'],
  ]],
  ['修羅場分享卡（存圖）', [
    ['share.duelTitle', '固定。顯示條件同修羅場頁。前三名並排、同樣大小、沒有皇冠與名次字樣'],
    ['share.duelEnding', '固定'], ['share.routeChange', '有換過領先時，最近兩次的日期與之後我常去的地方；不輸出比分'], ['share.routeSteady', '沒換過領先且第一名只有一位時'], 
  ]],
  ['分享卡', [
    ['share.pageTitle', '頁名（存圖檔名用）'], ['share.title', '固定'], 
    ['share.brand', '固定'],
    ['share.soloTitle', '單推分享卡使用；不用優劣形容詞'], ['share.soloLine', '單推分享頁結語'], ['share.ratioLabel', '單推分享版比例標籤'],
    
    
    ['share.ticketTotalLabel', '單推分享版選擇顯示張數時'],
    ['share.other', '成員超過 5 位時，合併第 6 位以後的比例條'],
    ['share.typeLine', '本人手動選擇類型後，分享卡顯示第一人稱自稱'],
    ['share.typeSuggestedLine', '類型選單維持自動建議時，卡面標明這是比例建議'],
    ['share.typeSolo', '比例建議或本人改選的「單推し」類型詞'],
    ['share.typeLean', '比例建議或本人改選的「單推し寄り」類型詞'],
    ['share.typeDD', '比例建議或本人改選的 DD 類型詞'],
    ['share.typeBox', '比例建議或本人改選的「箱推し」類型詞'],
    ['share.typeAuto', '類型選單預設值，顯示依比例建議的詞'], ['share.typeOff', '關閉分享卡上的類型詞'],
    ['share.typeLabel', '可改選或關閉類型詞的控制標籤'],
    ['share.quoteLabel', '本人可自填或清空的一句話欄位標籤'],
    ['share.quotePlaceholder', '本人一句話欄位的輸入提示，不會進入卡片'],
    ['share.composerLabel', '分享卡類型與一句話的設定區無障礙名稱'],
    ['share.draftSaveFailed', '分享卡設定寫回既有 reviewSaved 草稿失敗時'],
    ['share.drawsLine', '全年額外抽選中選 ≥1 且「卡底顯示額外中選次數」沒取消（預設開）；與券抽選分開計算'], ['share.drawsToggle', '全年中選 ≥1 時才出現的勾選項'],
    ['share.quipLabel', '自嘲選單標籤；一張卡最多一句，預設「不加」，本人選了才出現'], ['share.quipOff', '預設'],
    ['share.quipDry', '選項：額外抽選連續沒中 ≥3 部時才提供'], ['share.quipLegs', '選項：跑步達人有成立（趕場、單日人數、單日部數）時才提供'],
    ['share.quipDryLine', '選了「額外抽選連續落空」後；主詞是我'], ['share.quipLegsLine', '選了「趕場的腿」後；主詞是我的腿'],
    ['share.statsLine', '分享卡底部活動天數（天）、現場部數（部）與見過人數；不含張數'],
    ['share.statsLineWithTickets', '露版分享卡底部數字條，張數只在此小字出現'],
  ]],
  ['社群包（接龍句、給明年的我、關鍵字、最想再去一場、結語四模式、結尾句、最後一面）', [
    ['months.inviteZh', '投稿文最後一句（中文版，仍然零 hashtag）；預設開，關掉就不帶；只在投稿文，不進任何圖或影片'],
    ['months.inviteJa', '投稿文（日文版）的邀請句：接在內文之後、hashtag 之前'], ['months.inviteLabel', '12 格頁出口列、複製投稿文旁的勾選項名稱，預設勾選'],
    ['nextyear.title', '「給明年的我」頁標題；只有使用者寫了一句話才多這一頁，排在最後'],
    ['closing.line', '回顧最後一頁的結尾句，一字不改：有「給明年的我」頁時在那一頁底部；沒有時在 12 格卡底部（最後一頁）'],
    ['keyword.line', '使用者填了「今年的關鍵字」才出現：封面與分享卡各一行；詞本身原樣呈現，不進文案表'],
    ['lastday.title', '「今年的最後一面」頁標題；全年活動日 ≥2 天才有（只有一天時與はじめまして是同一場，不重複出）；日期場地之下是那天見的成員'],
    ['share.favLine', '使用者從今年場次手選「最想再去一次的一場」後，分享卡才多這一行；沒選不出現'],
    ['player.outroAuto', '有結語的頁（推しレース、修羅場、修羅場分享卡、單推）出口區的模式選單，預設；每次開回顧都回到這個'], ['player.outroWry', '結語改成一句對自己的自嘲（outro.wry）'],
    ['player.outroCustom', '結語改成使用者自訂的那句（設定裡的「自訂結語」）；沒寫就退回自動句'], ['player.outroOff', '站內、存圖、影片都不畫結語'],
    ['outro.wry', '自嘲版結語：只說我自己，不點名成員、不炫耀；四個有結語的頁共用同一句'],
    ['extras.section', '設定面板上方的區塊標題：使用者自填與自選'],
    ['extras.nextYearLabel', '給明年的我的輸入欄標籤（原樣呈現、可清空）'], ['extras.nextYearPlaceholder', '同上，輸入提示'],
    ['extras.keywordLabel', '今年的關鍵字欄標籤'], ['extras.keywordPlaceholder', '同上，輸入提示'],
    ['extras.favLabel', '最想再去一次的一場：選單標籤（從自己今年的場次手選，不是系統用張數挑）'], ['extras.favNone', '選單的「不選」'], ['extras.favOption', '選單每一項：日期與活動名'],
    ['extras.outroLabel', '自訂結語欄標籤'], ['extras.outroPlaceholder', '同上，輸入提示'],
  ]],
  ['12 格分享卡與投稿文', [
    ['months.pageTitle', '新出口卡頁名；統計中心直達按鈕與既有分享卡頁都能開啟'],
    ['months.title', '固定；9:16 直式卡標題'], ['months.subtitle', '固定；說明每月一格，也包含空白月'],
    ['months.month', '固定；卡片與編輯清單上的月份標籤'], ['months.brand', '固定；卡片底部本站名稱'],
    ['months.open', '既有分享卡頁旁的 12 格出口按鈕'],
    ['months.composerLabel', '投稿文編輯區的無障礙名稱'], ['months.languageLabel', '投稿文語言選擇'],
    ['months.languageZh', '中文投稿文選項'], ['months.languageJa', '日文投稿文選項'],
    ['months.tagLabel', '日文年度標籤的手動切換選項'], ['months.tagEarly', '12/20 以前預設；可手動改選'],
    ['months.tagLate', '12/21 起預設；可手動改選'], ['months.newTag', '日文投稿文區標明本站新標籤'],
    ['months.brandTag', '日文投稿文自帶本站新標籤；不預填張數'], ['months.postLabel', '可編輯投稿文字框的無障礙名稱'],
    ['months.postZh', '有實際活動日期時；只帶活動日數，不帶張數'],
    ['months.postZhNoDays', '沒有可用的活動日期時；不生成 0 日'],
    ['months.postJa', '有實際活動日期時；只帶活動日數、不帶張數與下旬標籤'],
    ['months.postJaNoDays', '沒有可用的活動日期時；不生成 0 日'],
    ['months.pickHint', '12 格頁的設定區頂端提示：每一格都能點開選成員'], ['months.pickCell', '每一格的無障礙名稱（可聚焦，Enter 開選單）'], ['months.pickTitle', '成員選擇器標題'], ['months.pickSearch', '搜尋欄的提示與名稱'],
    ['months.pickAuto', '該月有手動指定時才出現：清除手動、回到系統自動選的代表（沒紀錄的月份回到空格）'], ['months.pickClose', '選擇器 ✕ 的無障礙名稱（點外面、Esc 也能關）'], ['months.pickNone', '搜尋沒有結果時'],
    ['months.copyPost', '卡片出口旁一鍵複製；複製文字框目前內容'], ['months.copied', '剪貼簿寫入成功後'],
    ['months.copyFailed', '瀏覽器拒絕剪貼簿且選取文字 fallback 也失敗時'],
    ['months.dryLineOptIn', '只有有簽名連續未中選紀錄時出現；勾選才加附句'],
    ['months.dryZh', '本人勾選後加到中文投稿文；預設不加'], ['months.dryJa', '本人勾選後加到日文投稿文；預設不加'],
    ['months.editNotes', '展開每月短註編輯清單；每格可改或清空'], ['months.noteLabel', '各月份短註欄位的無障礙名稱'],
    ['months.notePlaceholder', '有代表成員時，自己的選填短註提示'],
    ['months.notePlaceholderEmpty', '空月預設候選文字可改寫或清空'],
    ['months.draftSaveFailed', '短註寫回現有 reviewSaved 本機草稿失敗時'],
    ['months.candDays', '編輯短註時該月欄位的建議選項：該月有活動日期時'], ['months.candPeople', '同上：該月最多人的那天見了 ≥2 位時'], ['months.candMember', '同上：該月代表成員第一次出現的日子'],
    ['months.emptyNote1', '空月輪替的輕量候選之一，可編輯或清空'],
    ['months.emptyNote2', '空月輪替的輕量候選之一，可編輯或清空'],
    ['months.emptyNote3', '空月輪替的輕量候選之一，可編輯或清空'],
  ]],
  ['各頁共用', [
    ['common.imported', '有紀錄沒有活動日期、改用匯入日（封面、戰役、今年的變化、簽名收藏底部）'],
    ['common.noVenue', '那一天沒有場地資料'], ['common.unknownMember', '紀錄沒有成員名稱'],
    ['common.partNumber', '只出現在核對頁：槓龜起訖有部號時'], ['common.partUnknown', '只出現在核對頁：槓龜起訖沒有部號時'],
    ['common.morePeople', 'はじめまして 超過 6 人'],
    ['common.credit', '頁面上有用到官方照片'],
  ]],
  ['播放器（按鈕、提示、空狀態）', [
    ['player.label', '給螢幕閱讀器的名稱'], ['player.close', '關閉鈕（螢幕閱讀器）'], ['player.previous', '上一頁鈕（螢幕閱讀器）'], ['player.next', '下一頁鈕（螢幕閱讀器）'],
    ['player.loading', '打開回顧、載入頭像時'], ['player.noData', '生成時發現 2026 沒有任何已發生的紀錄'], ['player.buildError', '計算回顧時出錯'],
    ['player.save', '固定按鈕；封面、紀錄、今年的變化、今年的修羅場頁沒有這個鈕'], ['player.toShare', '封面取代存圖的按鈕'], ['player.settings', '固定按鈕'], ['player.play', '推しレース暫停中'], ['player.pause', '推しレース播放中'], ['player.restart', '推しレース'],
    ['player.video', '瀏覽器支援錄影時'], ['player.videoSave', '影片錄好後'], ['player.making', '按下存圖後'], ['player.saved', '存好後'], ['player.saveFailed', '存檔失敗'],
    ['player.hideTicketCounts', '每頁存圖與影片出口旁的 session 開關；預設勾選'], ['player.ticketCountsHidden', '開關勾選時的狀態'], ['player.ticketCountsPublic', '取消勾選時的公開張數提醒'],
    ['player.rendering', '按下載影片後，產生影片的進度（直出 MP4；備援時是預先畫好各幀的階段）'], ['player.recording', '備援路徑：各幀畫好後，播放進錄影機的階段'], ['player.recorded', '錄完'], ['player.recordPolicyChanged', '錄影期間開關狀態變動，舊 policy 的影片被捨棄後'], ['player.recordFailed', '錄影失敗'], ['player.noRecording', '瀏覽器不支援錄影'], ['player.imageFailed', '圖片產生失敗'],
  ]],
  ['回顧設定', [
    ['settings.title', '打開設定'], ['settings.close', '設定面板右上的 ✕（螢幕閱讀器名稱）；點面板外面、按 Esc 也能關'], ['settings.section', '打開設定'], 
    ['settings.colorLabel', '螢幕閱讀器'],
    ['settings.ownPhoto', '該成員用的是你上傳的照片'], ['settings.officialPhoto', '該成員有官方照片'], ['settings.noOfficialPhoto', '該成員沒有官方照片'],
    ['settings.upload', '固定按鈕'], ['settings.removeUpload', '已上傳過照片'], ['settings.photoOff', '固定選項'],
    ['settings.badPhoto', '上傳的檔案讀不出來'], ['settings.done', '固定按鈕'],
  ]],

];

const FORMULAS = `## 判定公式

「張」是內部計算單位，頁面上不顯示。邊界值一律寫明算不算。

### 計數口徑
- 每筆：已參加數有值就用它；參加狀態未知用持有數；標記未參加、取消、刪除不算。官店與 WithLIVE 重複紀錄先合併。
- 只算 2026/1/1 到今天（日本日期）。沒有活動日期的用匯入日；這種紀錄不進「最大的一場」與單日紀錄。
- 一場＝連續日期合併。
- 抽選部＝distinct 日期×部。同一部只要任一成員列中選，就算該部中選；槓龜只沿著沒中的抽選部計數，起訖保留日期與部號，不以日期代表整段。

### 稱號與唯一一句
| 稱號／句子 | 輸入 | 門檻（剛好等於） |
|---|---|---|
| 趕場王 | 單日各部「人數 − 1」加總 | ≥6（算）；未達顯示「部內換隊列」（只在站內「紀錄」頁） |
| 自嘲：額外抽選連續落空 | 最長連續沒中的抽選部數 | ≥3（算）才提供；預設不加，本人選了才出現 |
| 自嘲：趕場的腿 | 跑步達人三項成立 | 見「頁面顯示」；預設不加，本人選了才出現 |
| 至高無上的單推 | 全年總數、冠軍佔比 | 總數 ≥30（算）且（只有 1 位成員 或 佔比 ≥90%（算）） |
| 結語戲劇句 | 冠軍總數 | ≥20；未滿用「今年的第一名是{冠軍}。」；平手句不受此門檻限制 |

一張分享卡最多一句自嘲（選單只能選一個）。「歐皇認證」「保底在哪裡」「離 10 次差 X 次」「難抽的都在這部」「包辦紀錄句」已全部刪除。

### 打法分型（修羅場頁）
前提：全年活動日 ≥4 天、且該成員總數 ≥20（都算）。依序判，符合第一個就停；都不符合就不貼標籤。
1. 一路領先型：每一個活動日結束時，累計都單獨第一。
2. 逆轉型：曾落後三人中某位（最後輸給自己的）至少 10（算），且至少是自己總數的 10%（算）。
3. 爆發型：單日最高 ≥10（算），且 ≥自己總數的 25%（算）。
4. 全勤型：出現天數等於全年活動日（100%）。
5. 安定型：出現天數佔全年活動日 ≥85% 且未滿 100%。

### 已刪除的頁（內部算法保留給核對頁）
部別人格、最華麗的一部（華麗度：S 10、A 6、B 3、C 1，每人一次）、最大的一場、額外抽選頁都不再是回顧頁，也不進任何出口文案。最大的一場與華麗度前三名只出現在核對頁（網址尾巴加 #review/2026?audit）；最大的一場的事實（那個月的活動天數、最多人的那天、代表成員第一次出現的日子）變成 12 格每月短註的建議選項。

### 跑步達人、同一部同一人（各自一頁，站內，不存圖）
- 跑步達人三項：趕場王（單日各部「人數 − 1」加總）、一日最多人、一日最多部。同一部同一人三項：同部最多人、同部單人最多、同一人一日最多部。兩組各自依「頁面顯示」的條件才列出。
- 平手時數量多者優先，再比日期早。

### 推しレース與結語
- 存圖與影片（分享出口）：藏張數時，長條只表示名次（同數同長度，最短也留 360 的長度，沒有灰階、沒有「最後一名」字樣）；影片前 3 秒先放冠軍的臉，本人取消隱藏時再加大數字；旁白主詞是我。
- 沉潛標籤：同一段只取全年度最長的空窗，空窗是兩個有紀錄日期中間沒有紀錄的天數，≥30 天才標示。動畫與戰役頁使用相同空窗天數。
- 最後衝刺：至少 3 個活動日。動畫進入最後兩個活動日時，以開始前（前面活動日結束時）累計第一、二名差距 ÷ 第一名 ≤15%（算）才標；活動日不足 3 天不標，長空窗標籤優先。
- 結語差距 =（第一 − 第二）÷ 第一。同分 → 平手句；≤15%（算）→ 險勝；≥35%（算）→ 沒有修羅場；中間看前兩名最後一次換領先是否落在後 1/3 活動日（是 → 到後段才甩開；否 → 早早就分出勝負）。平手超過 3 人時，上台列 3 人，句尾寫其餘同分人數。

### 單推觸發
全年總數 ≥30 且（成員只有 1 位，或第一名佔比 ≥90%）。觸發時修羅場頁換成單推頁。

### 12 格選人與分享規則
- 月格固定 12 格。每月挑「有活動日期的不同活動日最多」的成員；同活動日每位成員只算一次，不用張數決勝。並列依最早活動日、成員名稱 Unicode 編碼字典序、成員 ID 字典序，與資料輸入順序無關。
- 只取已發生活動日期，依回顧生成時的日本日期截止；未來行程不會進格。只有匯入日而沒有活動日期的資料不推測成活動月份。
- 有活動的月份，短註欄位提供三個建議（該月出門幾天、最多人那天見了幾位、代表成員第一次出現的日子），只用天數與人數，不含張數與部數；本人自己選或自己寫。
- 空月仍保留格子（用空心圓圈標示），輪替提供「這個月先存錢／在家補眠／行程先放空」短註建議；本人可改寫或清空。短註存進既有 IndexedDB 'reviewSaved' 回顧草稿，不改私人備份格式。
- 12 格卡只顯示月份、代表成員與本人短註，不顯示張數或場數；隱藏／顯示張數兩種開關狀態輸出相同。PNG 為 1080×1920（9:16）。
- 中文投稿文是一句情緒話，不加 hashtag；日文可編輯投稿文預設帶 #ここ11ヶ月を雑に振り返る見た人もやる，12/21 起改帶 #2026年振り返り，本人可手動切換，另加並標明本站新標籤 #星願2026。文案只可帶活動日數，不帶張數。
- 有簽名連續未中選紀錄時才提供自嘲附句選項，預設關閉，勾選後才放進投稿文。

### 分享卡比例與公開欄位
- 冠軍成員頭像置頂；比例條顯示前五名，成員超過五位時其餘合併為「其他」。隱藏張數時，總數未滿 30 不顯示百分比，比例條只用固定名次間距；總數至少 30 時文字顯示整數百分比、長條以 5% 階梯向下量化。露版依原分享政策顯示各列張數。
- 類型詞只依第一名比例提供可選建議：第一名佔比 ≥90% 為「単推し」、≥70% 為「単推し寄り」、≥40% 為「DD」、低於 40% 為「箱推し」。本人可改選或關閉，不用優劣形容詞。
- 一句話只顯示本人輸入的內容；清空後不補系統感想句。內容、類型選擇與尺寸寫回既有 IndexedDB reviewSaved 回顧草稿，不改私人備份格式。
- 卡底固定列活動天數、現場數與見過的人數；活動天數取有活動日期的 distinct 日期，現場數取 distinct 日期×部別，沒有部別的活動日算一場，見過人數只取有活動日期的成員。露版才在卡底小字增加張數總數。
- 信任註記固定一行：資料只存在瀏覽器、非官方粉絲作品、未來行程不進圖。只有 9:16：1080×1920（沒有尺寸選項）。

### 頁面顯示／隱藏與出口
| 頁 | 顯示條件 | 出口 |
|---|---|---|
| 封面 | 一定顯示（全年 0 時整個回顧不生成，入口停用） | 站內；按鈕「去分享卡」，不存圖 |
| 今年的戰役 | ≥1 場 | 存圖 |
| 跑步達人 | 趕場、單日人數、單日部數三項至少兩項 ≥2 且其中一項 ≥3 | 站內，不存圖 |
| 同一部、同一人 | 同部人數 ≥2、同部單人 ≥3、同人部數 ≥2 至少兩項成立 | 站內，不存圖 |
| 推しレース | ≥2 位成員且 ≥2 個活動日 | 存圖＋影片（前 3 秒冠軍的臉） |
| 至高無上的單推 | 見單推觸發 | 存圖 |
| 今年的修羅場 | 沒觸發單推、≥2 位成員、≥2 個活動日 | 站內，不存圖 |
| 修羅場分享卡 | 同修羅場頁 | 存圖 |
| 今年的變化 | ≥2 位成員、上下半年都有紀錄，且有 riser（增量 ≥max(10, 全年 5%)） | 站內，不存圖 |
| はじめまして | ≥1 位初見成員 | 存圖 |
| 簽名收藏 | 全年（drawn）簽名 ≥1 | 站內看清單；存圖是單件寶物卡 |
| 問答卡 | 能算出的題目 ≥4 | 存圖 |
| 我的推し（前三名） | ≥2 位成員 | 存圖 |
| 分享卡 | 一定顯示 | 存圖（9:16） |
| 12 格分享卡 | 一定顯示 | 存圖＋投稿文 |

每個出口旁都有「分享時隱藏張數」開關（預設隱藏、不跨次記住）。藏張數時只露：整數百分比（全年 <30 不露）、場數、天數、人數、簽名個數、額外中選次數；曲線與長條只留名次。

### 新出口的內容規則
- 推しレース影片：開頭 3 秒是冠軍的臉＋標題；取消隱藏才加冠軍累計大數字。落後的成員一樣用自己的顏色，不灰階、不寫最後一名。
- 修羅場分享卡：前三名並排、同樣大小、不放皇冠與名次字樣；藏張數時線條只表示每個活動日當天的前後順序，百分比只在全年 ≥30 時露出。第一名同分時結尾用「我的路線不只一條」，不點名。
- はじめまして：資料裡有 2026 以前的紀錄時，初見＝2026 以前沒見過；沒有時＝今年第一個活動日之後才出現，文案改用「紀錄裡第一次出現」。月份取該成員第一個有活動日期的月份。
- 簽名寶物卡：一次一個簽名；沒有記錄中選內容的券不算、不猜。
- 問答卡：最多 5 題，答案全部由資料算；藏張數時「最常去誰」只露整數百分比（全年 <30 則只寫名字）。
- 我的推し：前三名，同數同名次；藏張數時只露整數百分比（全年 <30 不露）。
- 分享卡小字：額外中選次數預設顯示、可關；自嘲一句預設不加、只能選一個。

### 簽名收藏與額外抽選中選怎麼算
- 中選只有一個來源：specialDrawingForRow 的回傳。簽名清單、簽名總數、問答卡的兩題、分享卡小字、額外中選次數全部由它推導，不另用券的 benefit 或活動名稱去猜「有沒有中」。
- 狀態閘：只有 drawn（有實證：WithLIVE 快照的 special，或券上 ticketComposition 明記的當選組成）才算。inferred（系統推定）、pending、unknown 一律不算，不進簽名、不進中選次數、不進抽選部統計；推定的列數只在核對頁標記。
- 轉讓列：中選強制 0，也不算抽選部（原本那一列已經算過，不重複）。
- 一筆簽名＝一個中選數量 1。類型判定：標記是サインA／サインB 就用它；標記是当選時看該張券的 benefit，含「私物」→ 私物サイン、含「色紙」→ 色紙サイン，分不出標「サイン」，不用活動名稱硬湊。
- 同一列多張券：以該列中選總數為上限，組成加總超過就截斷。重新分配類型時總數不變；中選數量無法對應到任何標記種類時，整列不列入簽名清單，核對頁標「簽名組成對不上」。
- 三處同數：簽名頁「今年拿到 N 個」＝ 簽名清單總和 ＝ 問答卡簽名題。額外抽選中選次數＝ drawn 的中選總和；它與 N 的差額只會是「非簽名的中選標記」（サイン会、サインC 以上、單寫サイン），核對頁逐項列出。
- 沒有記錄中選內容的券、只寫了 benefit 的券，都不算簽名。
`;

/** Extra synthetic years that reach branches the personas do not. */
function extraScenarios() {
  const make = (members, rows, extra = {}) => ({
    members: members.map((name, i) => ({ id: `m${i}`, name, group: '', aliases: [] })), events: [], applications: [], deletedRecords: [], sourceLinks: [], transfers: [], withliveLedger: null, importBatches: [],
    ticketLots: rows.map(([date, member, quantity, more = {}], i) => ({ id: `t${i}`, eventId: `e${date}`, eventDate: date, memberId: `m${member}`, part: more.part ?? 1 + (i % 3), format: 'physical', activityType: 'talk', ownedQuantity: quantity, attendedQuantity: null, participationStatus: 'unknown', paymentStatus: 'unknown', benefit: more.benefit ?? 'お話し会', ticketComposition: more.wins ?? [], source: { kind: 'withlive_physical' }, deletedAt: null, userEdits: {} })), ...extra,
  });
  const names = ['佐藤綺星', '長友彩海', '秋山由奈'];
  const days = ['2026-01-10', '2026-02-10', '2026-03-10', '2026-04-10', '2026-05-10', '2026-06-10'];
  return [
    ['合成：一路領先', make(names, days.flatMap(d => [[d, 0, 10], [d, 1, 7], [d, 2, 3]]))],
    ['合成：後段才甩開', make(names, [...days.slice(0, 5).flatMap(d => [[d, 0, 8], [d, 1, 9]]), [days[5], 0, 30], [days[5], 1, 3]])],
    ['合成：兩人且從沒落後但曾同分', make(names.slice(0, 2), [[days[0], 0, 5], [days[0], 1, 5], [days[1], 0, 20], [days[1], 1, 3], [days[2], 0, 6], [days[2], 1, 2]])],
    ['合成：爆發型', make(names, [...days.flatMap(d => [[d, 0, 12], [d, 1, 10]]), [days[2], 2, 40]])],
    ['合成：缺一天的全勤型', make(names, [...days.flatMap(d => [[d, 0, 12]]), ...days.slice(1).flatMap(d => [[d, 1, 9]]), [days[0], 2, 3]])],
    ['合成：早鳥型', make(names, days.map(d => [d, 0, 8, { part: 1 }]).concat(days.map(d => [d, 1, 3, { part: 5 }])))],
    ['合成：自由型', make(names, days.flatMap((d, i) => [[d, 0, 4, { part: 3 }], [d, 1, 4, { part: 4 }], [d, 2, 4, { part: 5 }], [d, 0, 1, { part: 7 }]]))],
    ['合成：有前年紀錄', make(names, [['2025-03-01', 0, 5], [days[0], 0, 8], [days[5], 1, 12]])],
    ['合成：14 人各中 1 個簽名', make(Array.from({ length: 14 }, (_, i) => `合成成員${i}`), Array.from({ length: 14 }, (_, i) => [days[i % 6], i, 3, { benefit: '色紙サイン', wins: [{ type: '当選', quantity: 1 }] }]))],
    ['合成：看不出種類的中選', make(names, [[days[0], 0, 3, { benefit: '', wins: [{ type: '当選', quantity: 1 }] }]])],
    ['合成：同一人跑最多部只有一組', make(names, [[days[0], 0, 2, { part: 1 }], [days[0], 0, 2, { part: 2 }], [days[0], 0, 2, { part: 3 }], [days[0], 1, 4, { part: 1 }], [days[0], 1, 1, { part: 2 }], [days[1], 1, 3, { part: 1 }]])],
    ['合成：長空窗＋換人領先', make(names, [['2026-01-10', 0, 9], ['2026-05-10', 1, 20], ['2026-05-11', 0, 2], ['2026-05-12', 1, 1]])],
    ['合成：下半年增加最多', make(names.slice(0, 2), [['2026-03-01', 0, 10], ['2026-09-01', 0, 30], ['2026-03-01', 1, 30], ['2026-09-01', 1, 40]])],
    ['合成：同日同人同種類簽名合併', make(names, [
      ['2026-03-01', 0, 3, { part: 1, benefit: '色紙サイン', wins: [{ type: '当選', quantity: 1 }] }],
      ['2026-03-01', 0, 3, { part: 2, benefit: '色紙サイン', wins: [{ type: '当選', quantity: 1 }] }],
    ])],
    ['合成：壓軸事實', make(names.slice(0, 2), [
      ['2026-03-01', 0, 10, { part: 4 }], ['2026-04-01', 0, 10, { part: 4 }], ['2026-05-01', 0, 10, { part: 4 }],
      ['2026-03-01', 1, 10, { part: 3 }], ['2026-04-01', 1, 10, { part: 3 }], ['2026-05-01', 1, 10, { part: 3 }],
    ])],
  ];
}

async function main() {
  const wording = await import(path.join(root, 'src/services/year-review/wording.mjs'));
  const listed = SECTIONS.flatMap(([, rows]) => rows.map(([key]) => key));
  const missing = Object.keys(wording.WORDING).filter(key => !listed.includes(key));
  const unknown = listed.filter(key => !(key in wording.WORDING));
  if (missing.length || unknown.length) throw new Error(`copy table out of date. missing: ${missing.join(', ')} unknown: ${unknown.join(', ')}`);

  const examples = new Map();
  const site = await startServer();
  const chrome = await startChrome();
  try {
    const tab = await openTab(chrome.port, `${site.origin}/index.html`, site.origin);
    const scenarios = [...PERSONAS.map(p => [`人設「${p.label}」`, p.data()]), ...extraScenarios()];
    for (const [label, data] of scenarios) {
      const log = await tab.evaluate(`(async () => {
        const { buildYearReview } = await import('/src/services/year-review/build.mjs');
        const { availablePages, treasureChoices } = await import('/src/ui/year-review/slides.mjs');
        const { monthNoteCandidates } = await import('/src/services/year-review/month-grid.mjs');
        const { createRace } = await import('/src/ui/year-review/race.mjs');
        globalThis.__wordingLog = [];
        const model = buildYearReview(${JSON.stringify(data)}, { todayJapan: '2026-12-11' });
        if (model.totals.tickets) {
          const policies = [undefined, { audience: 'share', showTicketCounts: false }, { audience: 'share', showTicketCounts: true }];
          for (const page of availablePages(model)) {
            for (const policy of policies) {
              if (!page.canvas) {
                page.render(model, policy);
                if (page.renderExport && policy) page.renderExport(model, policy, { pick: 0 });
                if (page.id === 'share' && policy) for (const quip of ['dry', 'legs']) page.render({ ...model, shareCard: { quip } }, policy);
                continue;
              }
              const canvas = document.createElement('canvas');
              const race = createRace({ model, canvas, sharePolicy: policy });
              race.drawFinal();
              if (${label === '合成：長空窗＋換人領先'}) {
                await new Promise(resolve => { const live = createRace({ model, canvas, sharePolicy: policy, onState: state => { if (state === "ended") { live.destroy(); resolve(); } } }); live.play(); });
              }
            }
          }
        }
        if (model.totals.tickets) { monthNoteCandidates(model); if (model.signs.length) treasureChoices(model); }
        const log = globalThis.__wordingLog; globalThis.__wordingLog = undefined; return log;
      })()`);
      for (const [key, sentence] of log) if (!examples.has(key)) examples.set(key, { sentence, label });
    }
    tab.close();
  } finally { chrome.close(); site.server.close(); }

  // Interface strings that only appear in states a render does not reach: filled with sample values and marked so.
  // Keep the full-site share copy represented too; the post-ready card does not exercise these detail-view keys.
  const fullVersionShareSamples = {};
  const missingFullShareKeys = Object.keys(fullVersionShareSamples).filter(key => !Object.hasOwn(wording.WORDING, key));
  if (missingFullShareKeys.length) throw new Error(`full-site share copy definitions missing: ${missingFullShareKeys.join(', ')}`);
  const samples = { 'player.rendering': { 百分比: 42 }, 'common.partNumber': { 部: 2 }, 'keyword.line': { 詞: '推し活' }, 'share.favLine': { 日期: '3月7日', 名稱: '合成活動' }, 'extras.favOption': { 日期: '3月7日', 名稱: '合成活動' }, 'months.pickCell': { 月: 3 }, 'months.pickTitle': { 月: 3 }, 'player.noData': { 年: 2026 }, 'player.buildError': { 原因: '資料庫無法讀取' }, 'settings.colorLabel': { 名字: '佐藤綺星' },
    'race.label': { 年: 2026, 名字: '佐藤綺星' },
    'months.postZh': { 年: 2026, 天數: 8 }, 'months.postZhNoDays': { 年: 2026 },
    'months.postJa': { 年: 2026, 天數: 8 }, 'months.postJaNoDays': { 年: 2026 }, 'months.noteLabel': { 月: 3 },
    'share.typeLine': { 類型: '箱推し' }, 'share.typeSuggestedLine': { 類型: '箱推し' },
    'share.typeAuto': { 類型: '箱推し' }, 'share.statsLine': { 活動天: 3, 現場數: 4, 人數: 2 },
    'share.statsLineWithTickets': { 活動天: 3, 現場數: 4, 人數: 2, 張數: 12 }, ...fullVersionShareSamples };
  for (const [key, values] of Object.entries(samples)) if (!examples.has(key)) examples.set(key, { sentence: wording.say(key, values), label: '示意值' });
  const cell = value => String(value).replace(/\|/g, '\\|');
  const lines = ['# 2026 回顧文案總表', '',
    '產生方式：`node tools/review-copy-table.cjs`。玩家回顧文案在 `src/services/year-review/wording.mjs`；核對頁文案另在 `src/ui/year-review/audit.mjs`，不在本表。',
    '範例都來自合成資料（我沒有你的真實資料）。「固定字串」表示介面上的按鈕或提示，內容就是模板本身。', ''];
  let count = 0;
  for (const [title, rows] of SECTIONS) {
    lines.push(`## ${title}`, '', '| # | 模板 | 觸發條件 | 範例（資料來源） |', '|---|---|---|---|');
    for (const [key, trigger] of rows) {
      count += 1;
      const template = wording.WORDING[key];
      const found = examples.get(key);
      const example = found ? `「${found.sentence}」（${found.label}）` : template.includes('{') ? '（這次的合成資料沒渲染到）' : '固定字串';
      lines.push(`| ${count} | ${cell(template)}<br><sub>\`${key}\`</sub> | ${cell(trigger)} | ${cell(example)} |`);
    }
    lines.push('');
  }
  lines.push(FORMULAS);
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs/year-review-copy.md'), lines.join('\n'));
  const withoutExample = Object.entries(wording.WORDING).filter(([key, template]) => template.includes('{') && !examples.has(key)).map(([key]) => key);
  const renderedExamples = [...examples.values()].filter(example => example.label !== '示意值').length;
  const sampleExamples = examples.size - renderedExamples;
  console.log(`sentences: ${count}; rendered examples: ${renderedExamples}; marked sample examples: ${sampleExamples}; templated without an example: ${withoutExample.join(', ') || 'none'}`);
}

main().catch(error => { console.error(error.message); process.exit(1); });
