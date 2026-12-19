# 川听

扫描英文文档 → 识别生词和词组 → AI 给每个词编新的语境句并挖空 → 读给你听（空位“嘀”一声）→ 你拼写 → 按 FSRS 安排复习。

## 下载

[![下载 Mac 版](assets/btn-mac.svg)](https://github.com/georageti/chuanting/releases/latest/download/chuanting-mac.zip)
[![下载 Windows 版](assets/btn-windows.svg)](https://github.com/georageti/chuanting/releases/latest/download/chuanting-windows.zip)
[![打开手机网页版](assets/btn-web.svg)](https://ting.chuanstudio.cn/)

下载后解压，打开里面的「先看我.txt」：先装 Python 3.10 以上，再双击「安装川听」（Mac 是 `.command`，Windows 是 `.bat`）。下载包里已经带好词典，不用再另外下载。所有版本见 [Releases](https://github.com/georageti/chuanting/releases)。

## 手机网页版

用手机浏览器打开 **[ting.chuanstudio.cn](https://ting.chuanstudio.cn/)**，不用装任何东西，国内不开 VPN 也能打开。iPhone 在 Safari 里点“分享 → 添加到主屏幕”，以后就像 App 一样打开；第一次打开后会在后台下载约 3MB 的词典（不耽误先用），下载完以后断网也能打开和练习。

- 没有服务器：识别生词词组、生词本、练习、复习都在手机浏览器里跑，数据只存在这台手机上。
- AI 逐句分析和编语境句：在「设置」里填自己的 DeepSeek（或 Claude）Key，手机直接调用接口。
- 朗读：单词和词组用有道词典的在线发音（大多是真人录音，后面两个词会提前载好），没有的词和整句用百度翻译的发音，国内都能直连；连不上时自动改用手机自带的朗读。
- 和 Mac 版互通：「设置 → 学习记录」里导出文件，在另一边导入，会合并、不覆盖。
- 和 Mac 版的区别：不能导出 MP3 听力包。
- 网页放在腾讯云 EdgeOne 的海外节点上（不用备案）。旧地址 georageti.github.io/chuanting 还在，打开会提示搬家；两个地址的数据各存各的，想搬过去就在旧地址导出学习记录、到新地址导入。

## 启动

**Mac**：在“应用程序”里打开 **川听**，或者按 `⌘ 空格` 用 Spotlight 搜“川听”。打开后可以在程序坞里的图标上右键，选“选项 → 在程序坞中保留”。快捷入口用 `python3 -I scripts/build_mac_app.py --install` 生成（装到 `~/Applications/川听.app`），项目文件夹挪了位置要重新生成一次。也可以双击 `启动川听.command`。

**Windows**：双击桌面或开始菜单里的 **川听**（安装脚本会建好这两个快捷方式），或者双击项目里的 `启动川听.bat`。不会弹黑色窗口。

两边都一样：

- 川听已经在运行时，再点只会打开网页；没在运行时，先在后台启动（约 1 秒），再打开网页。
- 用完在网页「设置」最下面点“关闭川听”。
- 在终端里启动：`.venv/bin/python run.py`（Windows：`.venv\Scripts\python.exe run.py`）。

第一次用之前，到「设置」里填 DeepSeek 的 API Key（platform.deepseek.com 申请）。不填也能用：程序会直接把原文句子挖空来练。手边没有英文的话，「文档」页可以点“填入示例短文试试”。

## 怎么用

1. **文档**：把 Word（.docx）、TXT、Markdown 文件拖进来，或者直接粘贴英文。程序会列出生词和词组，并附上原文例句。
   - 词表（Word、TXT、粘贴都行）逐行识别：带编号、音标、词性、中文意思，大写开头，一行两栏，都认得；词典里没有的词用词表里写的意思。词表默认一个不藏；文章里按筛选藏起来的、词典里没有的，会在列表下面写明。
   - 练词表里的词时只读这个词；音标、词性、中文不会拿英文嗓音念出来。没有正常分句的长段也会按单词边界分段处理。
   - **AI 逐句分析**（默认）：文档按句编号，每批约 2000 字符发给设置里的 AI。AI 读懂每一句，给出中文翻译，切出意群：短语动词、搭配、习语、固定表达，**词典里没有的也算**；难词和多义词按这句里的意思解释（比如 bank 是“河岸”）。每一处都核对：句号要对，片段要按顺序出现在原句里，对不上的丢掉。前 6 万字符交给 AI，更长的部分用词典。
   - **词组里的词不再拆成单词**：sit on the fence 里的 fence 不会单独列出；sb / sth 位置上的宾语照常算。
   - **单词**仍以 ECDICT 为底（还原变形、按考试等级和词频筛选），AI 挑出的词会带上“本文”意思，且不被等级筛掉。
   - 文档页有两个视图：“生词和词组”用来勾选加入生词本，“逐句解析”逐句显示翻译和意群释义。
   - 在“逐句解析”里可以自由加词：点意群勾选后“加入生词本”，或者用鼠标在句子里划选任意文字，上方会出现“加入生词本”。自选的文字先查词典，再让 AI 查它在这句里的意思；没经过 AI 分析的文档也能划选。
   - 朗读：扫描或重新分析后，服务端在后台先把每句语音合成好；打开逐句解析时网页也按顺序预取，点哪句就优先合成它后面几句。合成过的句子几毫秒就能播放。
   - 没填 Key、选了“不用 AI”、或者 AI 出错时，退回词典匹配并提示，词典里没有的短语这时认不出来；之后可以点“用 AI 重新分析”。
2. 勾选要练的词，点“加入生词本”。
3. **练习**：听句子，空位是“嘀”声，输入缺的词。可以用慢速、显示句子、中文提示、首字母这几个帮助，但用了帮助的那次只算“模糊”。
   - `Enter` 提交或进入下一个，`Esc` 重听。
   - 第一次练某个词时，AI 会现编语境句，之后会缓存。每个词有 2 句，轮流出现。
   - 每轮默认 **100 个**，首页或设置可改成 20 / 50 / 100 / 200 / 全部；“只复习”练到期词，想提前多练可用“全部过一遍”。每日新词额度独立保留。
   - **每天新词**可选 10 / 20 / 30 / 50 / 100 / 200 / 不限。选“不限”后可继续学完未学词；每轮仍按所选词数安排，想一次学完可把每轮词数设为“全部”。
   - **全部过一遍**覆盖整个生词本，**练这组**覆盖该组全部词条，不再截取前 20 / 30 个。每轮重新随机排序，轮内不重复。
   - 大词表每次准备 20 个词的语境句，自动接上下一批，进度显示本轮总词数。加载或保存失败可以重试；没有可用语境句的词会在结束页明确列出，不计作已练。
   - 练完一轮，结束页可以 **再练一遍**（刚才练到的词，换个顺序，练法不变），有没拼对的词时还可以 **只练没拼对的**。同一天再练不改复习排程。
   - **练法：语境句 / 纯单词**（首页切换，记在本机）。**纯单词**不用语境句、不调 AI，只读单词或词组本身，照川打的方式一个字母一个字母地拼：
     - 默认常驻显示中文释义（区分 right / write 这种同音词，不算看提示）：有“本文”意思的用文章里的意思，没有的取词典第一个义项；字母格提示词长；
     - 不区分大小写，弯撇号当作 `'`，空格、连字符、撇号的位置直接显示，不用打；
     - 词组里的 sb / sth / sb's / sth's / one's / oneself 显示成灰色的 `[sb]`，光标跳过，只拼实词，朗读时照常读成 somebody / something；
     - 打错一个字母：单词整词重打，词组只重打打错的那个词；
     - 评分和语境句模式一样：一次拼对算“记得”，错一两次或按 `Tab` 偷看算“模糊”，错满 3 次或点“不会”（`⇧↵`）算“忘记”，接着显示答案，照着打一遍才进入下一个；
     - 纯单词模式不练整句（整句先去掉再按每轮词数取词），首页的复习、新词、全部几个数也不算整句。`Esc` 重听，拼完后 `Enter` 下一个；
     - 手机上点字母格弹出键盘，练习时底部标签栏收起；用中文输入法打字不算错，只提示切换到英文键盘。
4. **导出 MP3 听力包**：每个词依次是：挖空句 → 停顿 → 答案和字母拼读 → 完整句 → 中文意思。适合通勤时听。
5. **生词本**：
   - **分组方式**：我的分组 / 按添加时间 / 按来源文档 / 按类型 / 不分组。按添加时间分组时，一周以内按天，更早的按月合并（跨年写成“2025年11月”）。
   - **大组切小组**：每 10 / 20 / 30 / 50 个一组（默认 20）。组里先按加入时间从早到晚排好再切，新加的词不会让已有小组的成员挪位；新的小组显示在上面。
   - **组进度**：每组显示“已学 x/N · 今天到期 y · 已掌握 z”和一条进度条（记忆稳定性到 60 天算掌握）。
   - **折叠**：每组可以折叠，记在本机；有“全部折叠 / 全部展开”。组多的时候默认只展开第一组。
   - **我的分组**：可以新建；分组名右边的“⋯”里有改名、删除分组（词留在生词本）、删除分组和里面的词。点“多选”勾选词，从底部操作栏加入分组、移出分组、删除、直接练所选的词，或者拿所选的词和朋友开对战；点开单个词也能加入分组。不在任何分组里的词归到“未分组”。删词或标为“已会”时，会自动从所有分组里拿掉。
   - **删词**：手机上左滑一个词，电脑上鼠标指着一个词，都会出现“删除”；要删一批就用“多选”，每组前面的勾可以整组选上。删完底下有 8 秒钟可以点“撤销”，进度和分组都会恢复；一次删超过 20 个词会先问一句。
   - 每组都能“练这组”，可选语境句或纯单词。
6. **生词本 → 导出到川词**：生成 `wordbook/1` 格式的文件，可以导入川词；“我的分组”按组名一起带过去。
7. **设置 → 导出 / 导入学习记录**：Mac 版和手机网页版用同一种文件（`chuanting-backup/1`），可以互相导入。文件里带着“我的分组”：合并时先按组号、再按同名找已有的组，成员取并集，不在生词本里或已标为“已会”的词不收；同一个文件导入几次结果都一样，旧文件没有分组也照样能导入。

## 实时对战

和同学、学生或朋友一起听同一组词拼写，大家**同时在线、一起开始**，拼的时候看得到彼此打到第几个字母。适合课堂上、宿舍里一起玩。不用注册。

1. **开房间**：首页点“开对战房间”，或者在生词本里某一组右边点“开对战”、多选几个词后在底部点“开对战”，打开开房面板：
   - **题目**：〔词库〕或〔我的生词本〕。词库有两组共 15 个：考试大纲（中考、高考、四级、六级、考研、雅思、托福、GRE，来自 ECDICT 的考试标签）和词书（初中、高中、四级、六级、考研、托福、SAT，来自 english-vocabulary）。生词本可以用整个生词本、某个“我的分组”，或者从哪一组 / 多选进来就用那些词（整句不出题，超过 100 个随机挑 100 个当题库）。
   - **玩法**：〔竞速〕〔抢答〕〔限时〕〔生存〕，见下面的“四种玩法”。选限时还要选 60、90 或 120 秒。
   - **每局几个词**：10、20、30、50、100，或者自己填（1–100）。限时和生存不用选：词库对战抽 100 个，生词本出题整个题库都拿来（拼得完、活得久就一直有词）。
   - 写个昵称，点“开房间”就进了房间，你是房主。一个房间最多 8 人，1 天后过期。
2. **叫朋友**：点“复制邀请”发到微信群，或者用手机的系统分享。对方用手机浏览器打开链接（`ting.chuanstudio.cn/?room=房间码`）直接进房间，不用等词典下载；也可以在首页输入 6 位房间码。
3. **大厅**：规则平时收成一行，点“修改”展开：房主能换玩法、改限时几秒、改每局几个词；词库对战还能换词库，大家马上看到，下面写着这个玩法怎么计分。朋友进来先填名字，再点“准备好了”（顺便打开手机的声音）。房主看得到谁准备好了，人齐了点“开始对战”；没准备的人也会一起开始，开始以后就不能再进人。点过“准备好了”的人刚切出去（15 秒内）时房主点了开始，名额还留着，切回来直接接着比。房主掉线 15 秒，房主自动交给最早进来的人。
4. **比赛**：倒计时 3.5 秒（这段时间里先把前 3 个词的读音下载好），各端按和服务器对过的时钟同时起跑。和纯单词模式一样一个字母一个字母地拼，读音和中文释义照常给，揭晓时显示音标；不能偷看，拼不出来只能“跳过这个词”。
   屏幕上方是**积分条**：每人一种颜色、名字、分数，按积分排，名次变了平滑换位；每人一排小格子是他当前这个词打到第几个字母（绿格是打对的，打错闪红），只传“打到第几个、对没对”，看不到别人打的字母；竞速时底下还有一条细线是拼到第几个词；生存时每人有几颗小红心（还剩几条命），出局的人变淡。加分时飘出“+10”“+12 连对 ×3”。
   限时的顶上写着“第几个 · 还剩 0:42”，到点自己停（提示“时间到”），等 1.5 秒出名次。生存的自己没命了，到下一个词开始时回到房间页**看别人比**：还剩几个人、第几个词、还剩几秒，揭晓时显示这个词（拼写、音标、释义）和谁拼对了。
5. **结束**：竞速是全员拼完，或者第一个人拼完 60 秒后；抢答是最后一个词揭晓完；限时是时间到；生存是只剩一个人活着（一个人玩就是没命了或者词出完）。名次先比积分，同分比用时；生存先比活得久，再比剩几条命，再比积分，名次表上标着“第几个词出局”“活到最后”。结束页有领奖台（前三名）、每人一行（积分、拼对几个、平均每个词几秒、按键正确率、最长连对），还有三个称号：最快一击（最快拼对一个词）、最稳（正确率最高）、连对王（最长连对，至少 3 个）。中途退出、掉线超过 60 秒的，按当时的进度算。没拼出来的词可以一键加进生词本；两个人以上拼完后大家都能看到“大家最常错的词”，只有开房间的人能点开每个人看错词。对战不写复习记录，不影响 FSRS 排程。
6. **再来一局**：名次出来后，房主点“再来一局”，大家留在房间里回到大厅，进度清空、换一批词，标题上显示第几局；这时新朋友也能进来。词库对战接着抽没出过的词（一个词库抽完一遍再换个顺序从头抽）；生词本出题时每局从题库里随机抽，先抽没出过的（全部都考时换个顺序）。房主已经走了的话，谁点谁当房主。一直有人在玩的房间不会过期。从第 2 局起，大厅和结束页显示**房间总分**：每一局的积分加起来，标出谁赢了几局。
7. **断线**：手机切到后台、换网络断了会自动重连（出了名次以后也保持连接，才收得到下一局），拼过的词会补报给服务器，不会丢也不会重复算；刷新页面直接回到房间，接着拼。同一个人在另一个页面打开同一个房间，旧页面会断开，点“重新连接”可以抢回来。

**四种玩法**（积分规则在大厅和进房间的页面上都写着）：

- **竞速**：大家拼同一组词，各拼各的。拼对一个 +10。第一个人拼完后，其他人还有 60 秒。
- **抢答**：一个词一个词来，大家同时听同一个词，比谁先拼对。第 1 个拼对 +10，第 2 个 +7，第 3 个 +5，其余拼对的 +3（按拼完用了几秒排先后，用时以手机报的为准，但不能比服务器收到的时间早 2.5 秒以上）。大家都答完（拼对、拼错、跳过都算），或者第一个人拼对后再过 5 秒（每个词最长 20 秒），揭晓答案、音标、释义和“谁最快、用了几秒”，3 秒后自动进下一个词。没答完的算超时。
- **限时**：60、90 或 120 秒内能拼多少拼多少，大家拼同一组词，各拼各的，计分和竞速一样（拼对 +10）。到点统一结束，到点后 1.5 秒内送到的成绩还算（网络慢）；没有“第一个人拼完后 60 秒”，也不记“没拼完”。
- **生存**：节奏和计分都和抢答一样。每人 3 条命，拼错、跳过、超时各扣一条，没命就出局，出局后只能看。两个人以上开局的，只剩一个人活着时揭晓完这个词就结束；中途退出算在这个词出局（排在这个词出局的人后面）。
- **连对加成**（四种都有）：连续拼对第 3 个起，第 3 个多加 2 分，第 4 个多加 4 分……每个最多多加 10 分；拼错、跳过、超时就断。

**词库**放在 `web/wordlists/`，由 `scripts/build_wordlists.py` 从 ECDICT（本机的 `data/dict.sqlite`）和 [KyleBing/english-vocabulary](https://github.com/KyleBing/english-vocabulary)（固定在一个提交上）整理出来，每个词只存拼写、音标和一句短释义，只收能听着拼出来的单词和 6 个词以内的词组。文件跟网站一起发布，对战时不去 GitHub 取（国内经常打不开）；选了哪个才下载哪个，手机版下载过的会存下来。词库对战时房主的浏览器用一个随机种子把整个词库洗一次牌，按顺序取这一局的词发给服务器，服务器只存这一局的词、种子和抽到第几个（种子只给房主看），所以房主换了手机、刷新页面也能接着抽。

隐私：服务器只存题目、昵称和进度，1 天后删除；“你是谁”靠浏览器里一串随机码，换了浏览器就算新的人。微信里也能玩，但微信内置浏览器的生词本和手机浏览器的不互通。Mac 版也能开房间和输入房间码，邀请链接一样指向手机网页版。

原来的“房间码挑战”（各自拼完看排行榜，不用同时在线）2026 年 12 月下线了，旧的挑战链接打开时会提示“已下线”。

免费额度：比赛中每报一个词写一次存储（alarm 时间没变就不重设）；抢答、生存每个词还要服务器按时间推进一次（多 1–2 次写入）；限时到点再写一次。打字进度每人 1 秒最多发 4 条、没变不发，服务器只转发不存盘（每个连接 1 秒最多转 6 条）。每个连接 1 秒最多处理 20 条消息，刷屏的多出来的直接丢掉。对战页最下面有“网络记录”，记连上、断开、重连和延迟，网络不好时可以复制出来排查。

## AI 来源

| 选项 | 说明 |
|---|---|
| DeepSeek（默认） | 国内可以直连，价格便宜。模型 `deepseek-chat` |
| Claude | 用官方 `anthropic` SDK 调用，默认模型 `claude-opus-5-5`，JSON Schema 结构化输出。已开启服务端兜底（`fallbacks: "default"`）：请求被安全分类器误拦时自动换模型重试。国内需要开代理 |
| 其他 | 任何 OpenAI 兼容接口（Kimi、通义等），填接口地址（到 `/v1`）和模型名 |
| 不用 AI | 直接把原文句子挖空 |

也可以不在网页里填 Key，改用环境变量 `DEEPSEEK_API_KEY` 和 `ANTHROPIC_API_KEY`。

## 目录

```
chuanting/   后端（FastAPI）
  extract.py   分句、分词、单词和词组识别（允许变形、拆开写、sb/sth 占位）
  lexicon.py   词典查询、词形还原
  ai.py        生成语境句和挖空，以及原文兜底
  tts.py       edge-tts 朗读与缓存；离线兜底 macOS say / Windows SAPI；MP3 听力包（miniaudio 解码，lameenc 编码）
  srs.py       FSRS-5（与川打 srs.js 同一套公式和参数）
  store.py     SQLite 和设置
  server.py    接口
web/         网页（原生 JS，支持深色模式）；typer.js 是纯单词模式的拼写器和手机输入框；touch.js 管手机上的键盘、返回键和防锁屏；room.js 是开房面板、词库抽词和房间码；battle.js 是实时对战
  fonts/       Funnel Display / Funnel Sans / DM Mono（本地，SIL OFL）
  icons/       taste-skill icons.mjs 下载的图标，来源见 icons-credits.json
  wordlists/   对战词库（scripts/build_wordlists.py 生成，出处和许可见 NOTICE.md）
scripts/build_dict.py   把 ECDICT 预处理成 data/dict.sqlite
scripts/build_wordlists.py  生成对战词库 web/wordlists/（要先有 data/dict.sqlite；第一次会下载 english-vocabulary 到 data/raw/）
scripts/build_mobile_dict.py  生成手机版的精简词典 mobile/dict/，并从 Python 导出共享常量 mobile/lib/shared.js
scripts/build_site.py   拼出手机网页版 dist/site/（推到 main 后 GitHub Actions 自动发布到 EdgeOne 正式地址和 Pages 旧地址）
mobile/      手机网页版：boot.js 启动；lib/ 里是 Python 后端的 JS 移植（识别、AI、复习、本地接口）；vendor/ 是打包好的 Claude 官方 SDK
tests/mobile/  手机版本地接口测试（node --test tests/mobile/，含分组、IndexedDB 升级、网站构建的版本号、词典后台下载、弱网和断网时的缓存、朗读卡住）、与 Python 版的识别对拍（node tests/mobile/parity.mjs）、
               Mac 和手机学习记录互导对拍（node tests/mobile/backup-parity.mjs）
scripts/setup.sh        Mac 一键安装
scripts/setup.ps1       Windows 一键安装（顺带建桌面、开始菜单快捷方式）
scripts/build_mac_app.py  生成 Mac 快捷入口 川听.app
scripts/make_ico.py     生成 Windows 图标 assets/chuanting.ico（在 Mac 上跑）
tests/test_scan_cases.py 扫描各种写法的词表、文章（用例在 tests/scan-cases.json，手机版用同一张表）
tests/run_tests.py      自测（119 项；加 --tts 会联网测语音和 MP3）。没下载完整词典时，先跑 python3 -I scripts/build_test_dict.py 拼一个测试用的
tests/test_sessions.py  练习范围、随机顺序、词数设置、分批完整性、纯单词模式、分组和备份合并回归测试
tests/session-flow.test.js  浏览器练习状态流回归（加载/保存重试、跨批次和结束统计、纯单词评分、再练一遍）
tests/typer.test.js     纯单词拼写器（重打、占位符、偷看、照着打）
tests/touch.test.js     手机专用：键盘弹出的判断、先聚焦占位输入框、系统返回键、不锁屏
tests/first-use.test.js  第一次用会碰到的几处（空生词本的首页、示例短文、不用 AI 时的设置、邀请复制不了时）
tests/room-setup.test.js      开房面板的前端流程（词库 / 生词本、每局词数、按种子抽词、多选开房、房间码、旧挑战已下线）
tests/word-delete.test.js     删词、删分组和撤销
tests/audio-fallback.test.js  手机网页版读单词：来源放不出来时怎么换
tests/battle-flow.test.js     实时对战的前端流程（假的 WebSocket：进房间、对时、倒计时、起跑、补报、断线重连、切到后台再回来、被拒、刷新接着拼、大厅换词库和收起规则）
tests/battle-quiz.test.js     对战第 2 期的前端（打字进度、抢答、换玩法、积分条、领奖台、称号、房间总分）
tests/battle-modes.test.js    对战第 3 期的前端（限时：选秒数、到点停、等名次；生存：小红心、扣命、出局后看别人比、分出胜负不进下一个词、结束页）
tests/room-harness.js         上面几个共用的假环境
room/        联机服务（Cloudflare Worker + Durable Object，SQLite 存储），域名 room.chuanstudio.cn
  src/common.js     校验题目和昵称、房间码、错词统计（纯逻辑）
  src/battle.js     实时对战的状态机、题目来源、计分、排名、定时事件（纯逻辑）
  src/room.js       每个房间一个 Durable Object：WebSocket（休眠接口），一个定时器排所有到期的事
  src/index.js      接口和跨域（只认 ting.chuanstudio.cn、github.io 和本机）
  test/             纯逻辑单元测试；e2e.mjs 起本机 wrangler dev 走真实 HTTP 和 WebSocket（房间有效期、对战的各种等待都改短）
  step0/            V2 动工前的国内连通性测速页（Cloudflare 和 EdgeOne 对比），留作记录
```

数据保存在：Mac `~/Library/Application Support/川听/`，Windows `%APPDATA%\川听\`（数据库、设置、语音缓存、导出的 MP3）。后台运行的日志：Mac 在 `~/Library/Logs/川听.log`，Windows 在数据目录里的 `川听.log`。设置文件里有 API Key。

## 安装

需要 Python 3.10 以上。词典数据太大，没有放进仓库，安装脚本会自动下载（ECDICT，约 63MB）并生成 `data/dict.sqlite`，最后跑一遍自测。

**Mac**

```bash
git clone https://github.com/georageti/chuanting.git
cd chuanting
bash scripts/setup.sh
```

**Windows 10 / 11**

1. 到 [python.org](https://www.python.org/downloads/) 安装 Python，安装时勾选 **Add python.exe to PATH**。
2. 下载本仓库（`git clone`，或者在 GitHub 页面点 Code → Download ZIP 并解压）。
3. 在项目文件夹里右键 `scripts\setup.ps1`，选 **使用 PowerShell 运行**。或者在 PowerShell 里运行：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
```

装完桌面和开始菜单里会出现“川听”。

**说明**：Windows 版没有在真机上测试过。代码里已经去掉了只有 macOS 才有的工具（音频解码改用 miniaudio，离线语音改用系统自带的 SAPI），Python 部分和 Mac 共用同一套代码。遇到问题欢迎提 issue。

## 联机服务

在 `room/` 里：

```bash
cd room && npm install
npm test                # 单元测试 + 端到端测试
npm run dev             # 本机跑在 127.0.0.1:8788；网页里执行 localStorage.setItem('chuanting.roombase','http://127.0.0.1:8788') 改连本机
npm run deploy          # 手动发布 Worker（需要先 npx wrangler login）
npm run deploy:site     # 手动拼网站并发布到 EdgeOne（需要先 npx edgeone login）
```

### 自动发布

推到 main 以后自动测试、发布，平时不用再手动跑上面两个 deploy：

- 网站：`web/`、`mobile/`、`scripts/build_site.py` 有改动 → GitHub Actions 的 `.github/workflows/pages.yml`：前端测试通过后，同时发布到 EdgeOne（ting.chuanstudio.cn）和 GitHub Pages。Actions 页面能手动点 “Run workflow” 重发。
- 联机服务：`room/src/`、`room/test/`、`room/wrangler.toml`、`room/package*.json` 有改动 → Cloudflare 的 Workers Builds 直接从这个仓库拉代码，在 `room/` 里跑 `npm ci && npm test`，过了再 `npx wrangler deploy` 发布到 room.chuanstudio.cn。设置在 Cloudflare 控制台 Workers 和 Pages → chuanting-room → 设置 → 构建（Node 版本用构建变量 `NODE_VERSION=22`，只发 main，预览分支不构建）；构建记录也在那里看。仓库里不用放 Cloudflare 的令牌，GitHub 上装的是 “Cloudflare Workers and Pages” 应用，只授权了 chuanting 一个仓库。
- 同时 GitHub Actions 的 `.github/workflows/room.yml` 也会跑一遍联机服务的单元测试和端到端测试（只测不发）。
- 测试没过就不发布。

发布到 EdgeOne 要用仓库的 secret `EDGEONE_API_TOKEN`（Settings → Secrets and variables → Actions）。最省事的是跑 `bash scripts/set_deploy_secrets.sh edgeone-cli`：直接用 `npx edgeone login` 时自动生成、存在 `~/.edgeone` 里的令牌（永不过期），不用复制粘贴。也可以在 EdgeOne Makers 控制台“设置 → API Token”里新建一个（在 chuanting-web 所在的工作空间里，过期时间选“永久有效”），再跑 `bash scripts/set_deploy_secrets.sh edgeone` 粘贴进去。

接口：`POST /api/challenges` 开房间（必须带 `kind: "battle"`；`src` 是题目来源，词库对战是 `{type: "list", id, name, seed, cursor}`；生词本出题可以带 `per` 每局几个词；`mode` 是玩法，`race` 竞速（默认）、`quiz` 抢答、`timed` 限时或 `survival` 生存；`secs` 是限时几秒，60、90 或 120），`GET /api/challenges/:code` 查看对战状态，`GET /api/challenges/:code/ws?token=…&name=…` 实时对战的 WebSocket（消息格式见 `room/src/battle.js` 和 `web/battle.js`；房主换题发 `{t: "pool", words, src, title}`，换玩法发 `{t: "mode", mode}`，改限时发 `{t: "secs", n}`；打字进度发 `{t: "typing", round, i, n, len, bad}`，服务器加上 pid 原样转给别人、不存盘）。旧的挑战接口（不带 `kind` 开房、`/start`、`/submit`）和旧挑战房间都回 410“已下线”。请求体不超过 64KB，一条 WebSocket 消息不超过 32KB，一局最多 100 个词，昵称不超过 16 个字。把 `chuanting.roombase` 设成空字符串可以关掉网页里的对战入口。

## 界面设计

沿用川 Studio 主页的视觉系统（taste-skill）：绿色主色 #1f6b3a、Funnel 字体、soft 圆角、arrow 按钮，UI 卡片放在 sand 亮底上；
按钮悬停上浮、按下回弹，卡片悬停上浮 2px，链接下划线从左画出，减少动态效果时全部静止。

- taste-skill UI 片段：voice 的波形条（播放器）、stat 的柱状图（最近 14 天练习次数）
- react-bits：DecryptedText（揭晓答案时字母乱跳后落定）、CountUp（数字滚动）：参考它们的效果，用原生 JS 重写（没有引入 React）
- 图标：Lucide 线性图标、DeepSeek 和 Claude 的官方标志、Word / Markdown / TXT 文件图标（taste-skill icons.mjs；折叠、新建分组、多选、键盘、对战五个是照 Lucide 官方路径手写的）
- 纯单词模式的字母格、逐字母判定和手机输入框照搬自川打（ChuanDa）

视觉氛围按“朦胧柔焦美”参考：低饱和粉蓝光晕在底层缓慢漂移，侧栏、列表和卡片是磨砂玻璃，全屏一层很淡的胶片颗粒，主按钮和播放键带粉蓝光晕，大标题后有错位叠影；练习时侧栏和进度退到朦胧里只留卡片清晰，悬停列表时其余行变朦胧，内容出现时从模糊对焦，换卡片带横向运动模糊。正文对比度不降；减少动态效果时动画全停。

## 致谢

- 词典：[ECDICT](https://github.com/skywind3000/ECDICT)（MIT），许可证在 `data/raw/ECDICT-LICENSE`
- 对战词库：ECDICT 的考试标签，和 [KyleBing/english-vocabulary](https://github.com/KyleBing/english-vocabulary)（BSD-3-Clause）的词书
- 语音：[edge-tts](https://github.com/rany2/edge-tts)（微软 Edge 朗读服务）；连不上时退回 macOS 自带的 `say`
- 动效参考：[React Bits](https://reactbits.dev)（DecryptedText、CountUp）
- 思路参考：LuteOrg/lute-v3（多词词组匹配）、vocabsieve（已会词过滤）、tomato-vocast（留停顿让你先猜）、podcastfy（大模型写稿再合成语音）

## 许可证

川听的代码以 [MIT 许可证](LICENSE) 发布。

随项目一起分发或使用的第三方内容，各自沿用原来的许可：

- 词典 ECDICT：MIT，见 `data/raw/ECDICT-LICENSE`（词典文件本身由 `setup.sh` 下载，不在仓库里）
- 对战词库 `web/wordlists/`：整理自 ECDICT（MIT）和 english-vocabulary（BSD-3-Clause），两份许可全文见 `web/wordlists/NOTICE.md`
- 字体 Funnel Display、Funnel Sans、DM Mono：SIL Open Font License
- Claude 官方 JavaScript SDK（打包在 `mobile/vendor/anthropic-sdk.js`）：Apache-2.0，见 `mobile/vendor/anthropic-sdk.LICENSE`
- 图标：Lucide（ISC）、VSCode Icons（MIT）、SVG Logos（CC0），出处见 `web/icons/icons-credits.json`；DeepSeek、Claude 的标志是其所有者的商标，只用来标明对应的服务
