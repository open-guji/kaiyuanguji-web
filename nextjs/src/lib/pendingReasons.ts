/**
 * 待审原因 PendingReason（sheldon 2026-11-03 定）：待审单每格的 `pending_reason`。
 * **真源在 guji-manager** `guji_manager/review/pending_reasons.yaml`；本文件由
 * `python -m guji_manager.review.pending_reason --json` 导出 JSON，再用 kaiyuanguji-web `ops/gen_pending_reasons_ts.py <json> <本文件>` 生成；改码表请改 guji-manager、再重新生成，别手改。
 * 每条上面的注释是 yaml 的 `detect`：这个原因在管线哪一步、按什么判出来的。
 * 不认识的值一律按 `unknown` 显示（不确定就写 unknown）。
 * 改过名的旧值（book-text 和已发的旧待审单里还有）经 PENDING_REASON_RENAMED 映射到新名。
 */
export const PENDING_REASON_VERSION = 1;
export const PENDING_REASONS = {
    // S01 seg_page_unaligned：正文页（非职名等页型）上本格无整理本对位（〓 不算），且同页无对位格 ≥10；或本格是弱证据格（有对位、机器字不同）且本列一致率 <0.5、同页这样的格 ≥10；已钉页直接人审
    "seg_page_unaligned": {
        "code": "S01",
        "category": "segmentation",
        "route": "algo",
        "label": "整页对不上",
        "hint": "这一页很多格都对不上参校本，多半是切分或对位错了，请看整页",
        "ui": "page"
    },
    // S02 seg_col_unaligned：本格无对位、整理本有字，且同列无对位格 ≥5
    "seg_col_unaligned": {
        "code": "S02",
        "category": "segmentation",
        "route": "algo",
        "label": "整列对不上",
        "hint": "这一列可能挤格或整列错位",
        "ui": "page"
    },
    // S03 col_width_out_of_band：页打 flag col_width_out_of_band（cv#929 border_detect_gate 1.3，送审不拦）
    "col_width_out_of_band": {
        "code": "S03",
        "category": "segmentation",
        "route": "algo",
        "label": "列宽异常",
        "hint": "本页列宽不均，版框可能量错，先看整页",
        "ui": "page"
    },
    // S05 manual_cells_remapped：cv v0.9.6 起 row_segment 列旗 manual_cells_remapped（钉子按 geom 换算、角点位移 >3px）；出单时这一列的格（含已放行的）捞回待审，挂 doubt manual_cells_remapped（manager v0.6.36）
    "manual_cells_remapped": {
        "code": "S05",
        "category": "segmentation",
        "route": "human",
        "label": "钉子换算待核",
        "hint": "这一列是人钉的格，列图变了、钉子已自动换到新列图，有的格挪了 3px 以上；看格框还框不框得住字，字对就确认",
        "ui": "confirm"
    },
    // S04 seg_defect：人或闸标了切坏格（confirm v=seg_defect，或单上 cls=seg_defect）；史記夹注两行分法不均、按整理本切的格（doubt 码 jiazhu_uneven，cv#1011）也归这里，细分 jiazhu_uneven；整理本这位没字、且格框比本页同类格小得多（边长 <0.6 倍中位数，或长宽比 <0.35；半截字、墨点、框角）的碎片格也归这里，细分 clipped（R02 深挖 11-06）
    "seg_defect": {
        "code": "S04",
        "category": "segmentation",
        "route": "human",
        "label": "切坏格",
        "hint": "这一格切得不完整，机器认不出字；请看书影，把字直接写进框里",
        "ui": "free"
    },
    // L06 symbol_cell：整理本这一位没字（ref 为空），且机器字∈口囗□日四，或库前三含○（cv symbol_ref_blank 缺省开后同口径，GUJI-777）；与 seg_defect 并判时让给本类——原先这类格因格框小（frag）被归 seg_defect/clipped，其实框没切坏（SJ 12-08，史記 17/40/41 册 7 格）；人或闸明确标的 seg_defect（cls／疑问码）仍归 seg_defect。detail 写符号本身（○ 或机器字）。按符号批量定人裁模板见 wiki/反馈迭代/符号格批量定人裁.md
    "symbol_cell": {
        "code": "L06",
        "category": "glyph_lib",
        "route": "human",
        "label": "符号格",
        "hint": "图上是圈号○一类的符号，整理本这一位是空的，库首位被认成口、囗、日等；框没切坏，看图确认是不是符号",
        "ui": "confirm"
    },
    // D01 occluded_with_ref：成因 D（印章框内＋噪点≥4），整理本有字
    "occluded_with_ref": {
        "code": "D01",
        "category": "occlusion",
        "route": "algo",
        "label": "有遮挡",
        "hint": "被印章或污渍遮住，下面的小字是参校本的字，看图上像不像",
        "ui": "confirm"
    },
    // D02 occluded_no_ref：成因 D，整理本这位空或〓（occ.ref_blank=true）
    "occluded_no_ref": {
        "code": "D02",
        "category": "occlusion",
        "route": "human",
        "label": "有遮挡且参校本缺",
        "hint": "被盖住了，参校本这里也没有字，请尽量从图上读",
        "ui": "free"
    },
    // H01 hard_pair：本格机器字、整理本字、库首选里出现的字全在 {日 曰 己 已 巳} 内，且至少两个不同；或三者同字而字组是 jys/ry、或库前两名都在组内（A24 Z01 深挖 11-06）
    "hard_pair": {
        "code": "H01",
        "category": "hard_pair",
        "route": "deferred",
        "label": "极难形近",
        "hint": "日曰、己已巳这类刻法几乎不分的字，留到加标点、识专名时一起按文意定",
        "ui": "choose3"
    },
    // Z01 group_abstain：有字组证据、字组没定字，解法一个字都没给（补放、联合判、复核都算；场景写在 detail「组:lift|joint|review」）；字组只是同字异形之争（一个字）也落这里
    "group_abstain": {
        "code": "Z01",
        "category": "group",
        "route": "llm",
        "label": "形近字·没把握",
        "hint": "形近字，几种判法都没给出字，请按前后文选",
        "ui": "pick"
    },
    // Z02 group_conflict：解法给了 ≥2 个不同字（同字异形先折叠，manager#296）；补放、联合判、复核都算。联合判只有一个字（共字组没表态）不算，归 Z07
    "group_conflict": {
        "code": "Z02",
        "category": "group",
        "route": "llm",
        "label": "形近字·判法打架",
        "hint": "几种判法给了不同的字，请按前后文选",
        "ui": "pick"
    },
    // Z03 group_demoted：复核（decision=demote），解法只给一个字、与放行字不同；复核时解法没给字归 Z01、≥2 字归 Z02、整理本是组里另一形（group_flow_ref_dissent）归 Z04
    "group_demoted": {
        "code": "Z03",
        "category": "group",
        "route": "llm",
        "label": "形近字·复核推翻",
        "hint": "复核给了与放行字不同的字",
        "ui": "pick"
    },
    // Z04 group_ref_dissent：解法给了一个字，参校本（现役或坐标对位）是另一个真字：补放 why=ref_dissent/coord_dissent，复核疑问码 group_flow_ref_dissent；参校字是〓的不算，落 R01（A24 Z 类梳理 11-07）
    "group_ref_dissent": {
        "code": "Z04",
        "category": "group",
        "route": "llm",
        "label": "形近字·与参校本不同",
        "hint": "判法给的字和参校本这里的字不一样",
        "ui": "pick"
    },
    // Z05 group_weak：已停用；原为字组其余情况（why=joint/weak）
    "group_weak": {
        "code": "Z05",
        "category": "group",
        "route": "llm",
        "label": "形近字·证据弱（已停用）",
        "hint": "已停用（2026-11-06）：旧数据里还有，不再产出；字形单路没把握并入 Z01，整理本缺位落 R 类",
        "ui": "pick"
    },
    // Z07 group_unconfirmed：解法只给一个字（同字异形折叠后），why=weak（给字的只有不许单独补放的解法，lift_needs）或 why=joint（联合判共字组弃权／没表态）（A24 Z 类梳理 11-07 新增；原落 Z01、Z02）
    "group_unconfirmed": {
        "code": "Z07",
        "category": "group",
        "route": "llm",
        "label": "形近字·差一路确认",
        "hint": "判法给了一个字，但还差另一路（另一种判法或相邻字组）确认，请看这个字对不对",
        "ui": "confirm"
    },
    // N01 near_form_guard：guard=conflict/never_match，或参校字与机器字／库候选前三构成手工形近表（cv NEVER_MATCH_FAMILIES）里的一对；仅疑问码 near_form（家族字碰巧在候选里）不算（A24 N01 深挖 11-06）；疑问码 iron_near_pair（cv v0.12.16 铁形近对降级，evidence.iron_near_pair={partner,gap,ref}）、ctx_oppose（cv 4b 语料上下文模型以 ≥0.99 的把握选同组另一字、两字字形分差 ≤0.01，evidence.ctx_oppose={char,p,gap,ctx,seen}）、near_agree_conflict、pair_clf_opposite、pair_clf_oppose、no_exemplar（与 cv char_decide_reasons._near_form 对齐）直接算
    "near_form_guard": {
        "code": "N01",
        "category": "near_form",
        "route": "llm",
        "label": "形近字",
        "hint": "有长得很像的字（十士、西酉…），要结合前后文看",
        "ui": "pick"
    },
    // V01 variant_pair：整理本字与库首选或机器字是异体对（边分型 T1／T2；T3 通假、简繁不算；前五里其它候选不看，A24 V01 深挖 11-06），且不在字组里；或 why 含 ref_lib_variant/variant_indirect/replace_form/channel_off/variant_tie（cv v0.12.16 异体平票退待审，evidence.variant_tie={char,lib_top,channel,gap,side}）
    "variant_pair": {
        "code": "V01",
        "category": "variant",
        "route": "human",
        "label": "异体字",
        "hint": "两个字是异体，要确认本书刻的是哪个",
        "ui": "pick"
    },
    // V03 lib_tie_pair：疑问码 lib_tie_pair（cv seed_admit 证据计分 admit_risks.tie_pair_pass，CV4 12-23）：书层 char_decide.tie_pairs（active 的无序字对，缺省空＝不生效）命中，库首位与次位恰是这一对字、分差小于 TIE_PAIR_GAP（0.02）。人裁、种子格、已出版放行格不动。detail 写「字对」（按码位排序，如 㑹會）；evidence.lib_tie_pair={pair,gap,ref,basis}。priority 48：在形近字组／极难形近（≤46）之后、参校本缺位和 V01 异体字之前——命中的格以这一条为准，不再落到 V01 或 N01。与 V01 的区别：V01 是整理本字与库首位是异体对（写法口径问题）；V03 是库本身给不出两形的先后（刻例证据不足以分开），表由人定、只对登记的字对生效。
    "lib_tie_pair": {
        "code": "V03",
        "category": "variant",
        "route": "human",
        "label": "分不开的字对",
        "hint": "本书登记过「这两个字刻例分不开」，这一格库里两形平局，请看图定本书刻的是哪个",
        "ui": "pick"
    },
    // V02 variant_form_open：疑问码 form_open：seed_admit 整理本通道放行位，整理本字在用字账（variant_ledger）≥2 写法的同义组里、decide_form 定不了写法（不是形近字组流程产生的）。旧名 group_form_open、码 Z06（2026-11-07 改归异体类，Z06 不再用）
    "variant_form_open": {
        "code": "V02",
        "category": "variant",
        "route": "algo",
        "label": "写法待定",
        "hint": "知道是哪个字，但不确定本书刻的是哪种写法，只在组内写法里挑",
        "ui": "pick"
    },
    // C01 stage_missing：刻例数读不到（没接字形库／库读错／空壳），带 lib_miss 码（5a 判 diff）的有参校字的格；detail 写缺的是什么：glyph_db（刻例数读不到）、group_prompt:<组>／group_model:<组>（书层缺文意提示词／字组模型，字组本该管却没跑；需给配置目录才判）、ref_corpus（cv align_ref 写 ref_unreadable：配了整理本读不到；老产物只有「整理本读不到」备注，分不出故意不配，不判）、alt_cols（备选切分列换成备选对位后一个参校字都没有而主切法有，键对不上）。原落 lib_unrecognized 细分 lib_diff（12-10 起；更早落 lib_missing，全唐文 99/100 格误标）。classify 在 lib_missing 分支里直接给，不走 priority 顺序
    "stage_missing": {
        "code": "C01",
        "category": "stage",
        "route": "algo",
        "label": "管线缺件",
        "hint": "这一格没法判，因为管线缺了东西（字形库读不到、字组模型或提示词缺、参校本读不到）；先补件重跑，不用人看",
        "ui": "confirm"
    },
    // L01 lib_missing：参校字在本书库里 0 例（第一次进库；刻例只算本书版本，借来的不算；A23 11-06）。11-07 起只留这一种：5a 判 diff 但本书库已有这个字（≥3 例）的印糊整字改归 L05／L04，整理本这一位没字的（ref_blank）改归 R02。没接字形库时（不知道刻例数）仍按 5a 判 diff（why 含 lib_miss／「库里没有」）归这里
    "lib_missing": {
        "code": "L01",
        "category": "glyph_lib",
        "route": "human",
        "label": "字形库缺这个字",
        "hint": "本书字形库里没有收到参校本这个字的字形（可能确实少见，也可能字图被污渍或框线盖住、没认出来）；请看图确认是不是参校本的字",
        "ui": "pick"
    },
    // L02 lib_sparse_dissent：参校字在本书库里 1～2 例（只算本书版本；0 例归 L01），不论机器字是否＝参校字（11-07 起 L03 并入；机器字＝参校字的多半是上下文选了形近字、被护栏 ctx_guard_ref 改回）；大模型选中的若是这个少样本字 → 回人审。detail 写「参校字>机器字」
    "lib_sparse_dissent": {
        "code": "L02",
        "category": "glyph_lib",
        "route": "llm",
        "label": "刻例太少",
        "hint": "这个字本书库里只有一两个刻例，库认不准；机器字和参校本可能一致也可能不一致，请看图确认是不是参校本的字",
        "ui": "pick"
    },
    // L03 lib_sparse_agree：已停用；原为参校字本书库 1～2 例且机器字＝参校字（A23 第 6 轮梳理，sheldon 11-07 并入 L02）
    "lib_sparse_agree": {
        "code": "L03",
        "category": "glyph_lib",
        "route": "human",
        "label": "刻例太少（已停用）",
        "hint": "已停用（2026-11-07）：旧数据里还有，不再产出；本书库 1～2 例的格一律落 L02",
        "ui": "pick"
    },
    // L04 lib_unrecognized：兜底——有参校字、机器字（seed_admit char）＝参校字、前面各条都没中（不看刻例数、不看库认不认；不接字形库时 L02 的格也落这里）。另收 5a 判 diff 而本书库已有这个字（≥3 例）、没带乱码闸码的印糊整字（细分 lib_diff，11-07 起，原落 L01）。细分见 pending_reason_detail（reasons.lib_unrecognized_kind）；旧人裁锚点漂移（human_unbound）改归 X01
    "lib_unrecognized": {
        "code": "L04",
        "category": "glyph_lib",
        "route": "algo",
        "label": "库认不出",
        "hint": "库里有这个字，但这一格认不出，多半是印淡或压了框线",
        "ui": "pick"
    },
    // L05 garble_gate：why 含 ctx_garble_shape / shadow_veto / ctx_garble_rare，且整理本这位有字（无对位的糊格落 R02）；11-07 起也收 5a 判 diff（cov<0.85）、本书库已有这个字（≥3 例）而带这些码的格（原落 L01）
    "garble_gate": {
        "code": "L05",
        "category": "glyph_lib",
        "route": "algo",
        "label": "像框线或墨点",
        "hint": "格图印糊，库首位是错字被乱码闸拦下；整理本字多半是对的，先看图",
        "ui": "free"
    },
    // R03 glyph_pending：整理本这位是私用码，且该码位在私用码表里登记为「已判定待收」（sheldon 11-05）；没登记过的仍记 ref_lacuna。detail 只写永久编号「来源:码位」（如 daizhige:U+E123、siku-qiefen-v2:U+F1001；两套码不一一对应，必须带来源；占位码 U+1001 等以图代字属真图，不进待收字）
    "glyph_pending": {
        "code": "R03",
        "category": "reference",
        "route": "deferred",
        "label": "待收字",
        "hint": "整理本这里是没收进 Unicode 的僻字，暂时找不到合适异体字；已判过，页面先显示字图不留字，将来找到字按码位统一回填（不同于真图／小篆的留图不留字）",
        "ui": "confirm"
    },
    // R01 ref_lacuna：整理本这位是〓、▣（以图代字）或私用码；先走新图源文本层与私用码表（cv#932），再大模型，读不准的人审
    "ref_lacuna": {
        "code": "R01",
        "category": "reference",
        "route": "algo",
        "label": "参校本缺字",
        "hint": "参校本这里写的是〓（没码位的生僻字）或▣（以图代字），请从图上读；若是字形引述（「古文作〓」「說文作〓」等），不硬录常用字，标「图片格」只留图，说明写引述什么字",
        "ui": "free"
    },
    // R02 ref_gap：整理本这位没字，且不成片（不属 S01/S02）
    "ref_gap": {
        "code": "R02",
        "category": "reference",
        "route": "llm",
        "label": "参校本这里没字",
        "hint": "参校本这一位没有字（漏字或引文异文），请核对",
        "ui": "pick"
    },
    // R05 ref_simplified：cv 第四步放行闸 seed_admit.ref_simplified_veto（缺省开，CV4 12-17）：放行字就是整理本（参校本）字、它在强简体字清单（cv config/dicts/simplified_strong.txt）里，而库首位不是对应繁体（库没认出、库判 diff、或库首位就是它自己且没判 same）→ 退回待审，疑问码 ref_simplified，detail 写「简体字/库首位」如 实/實。库首位是对应繁体且没判 diff 的格不进待审，直接换成繁体放行（evidence.ref_simplified.via=lib_swap）。起因：脉经 2:29:2:13a、4:36:11:4b 参校简体「实」被写进文本，GM2 12-17 全库扫出 186 格现代简体（史汉后三国参校本是殆知阁简体语料）
    "ref_simplified": {
        "code": "R05",
        "category": "reference",
        "route": "human",
        "label": "参校本简体字",
        "hint": "参校本这里是简体字，刻本应是繁体（或刻形本就是简俗写），请看图定字",
        "ui": "pick"
    },
    // R04 ref_none_solo：本页／本列没配参校本或参校本读不到（ref_by_design，align_ref ref_kind none／note「未配置整理本」「整理本读不到」、none_cols）、没有参校字，且不是旧人裁绑丢（human_unbound 仍归 X01）。原落 L04 lib_unrecognized 细分 no_ref（全唐文 12-10 看图 6/7 机器字清楚且对，不是库认不出）；放行靠看图第二路（12-10 Sheldon 口径：机器≥0.95＋图清楚＋另一模型盲读同字，先剔切分嫌疑格）
    "ref_none_solo": {
        "code": "R04",
        "category": "reference",
        "route": "llm",
        "label": "无参校本·单证据",
        "hint": "这一页（或这一列）没有参校本可对，机器字是唯一证据；看图确认机器字对不对",
        "ui": "pick"
    },
    // T01 table_unreviewed：格所在列 col≥100000（is_table_col）。排在所有原因之前：表格格没有参校本对位、没有 u 账，借 ref_none_solo／lib_unrecognized 会混进正文待审统计（GM2 12-22，CV4 问）。预填字（cv table_pre 的 pass_v3／候选字／置信度）是独立产物，不进原因表；审页读它做预填，不放行、不写书文
    "table_unreviewed": {
        "code": "T01",
        "category": "table",
        "route": "human",
        "label": "表格格·未审",
        "hint": "表格页（声明为 table 的页，列号≥100000）上的格：机器只识字、不放行；有「机器较有把握」标记的是预填字，不默认选中，点了才算人裁",
        "ui": "page"
    },
    // P01 ref_ocr_diff：Step6 align_ref 文本对位：识别字（字形库首位）与参校本 difflib 对位落在 replace 段（align_op=replace / why=replace_align）
    "ref_ocr_diff": {
        "code": "P01",
        "category": "mismatch",
        "route": "llm",
        "label": "识别字与参校本不同",
        "hint": "机器识别的字和参校本对位时就不同（对位的 replace 段），位置可能差一两格",
        "ui": "pick"
    },
    // P02 ref_final_diff：不是 P01（没有 replace 标签；align_op 落在 coord），有整理本字、机器字≠整理本字、没被任何通道放行（reasons.py：has_ref and char != ref）
    "ref_final_diff": {
        "code": "P02",
        "category": "mismatch",
        "route": "llm",
        "label": "定字与参校本不同",
        "hint": "文本对位没给这格标签、整理本字只来自坐标对位，机器字和它不同；坐标对位的参校字只是位置猜测，不可当证据，按「无参校·单证据」看图（全唐文 12-11 抽 23 格参校字 0 次对；机器字对约三成，其余机器错、切分问题或文意组），不是真异文",
        "ui": "pick"
    },
    // X08 excl_page_changed：doubt excl_page_changed（cv v0.12.46：排除行带 page_sha256、与现行页图不符的人裁行；规则行摘要不符只是不再排除，不进待审）
    "excl_page_changed": {
        "code": "X08",
        "category": "review",
        "route": "human",
        "label": "页图换过",
        "hint": "这一格以前被人排除过，但所在页的原图换过了，请看一眼现在的图",
        "ui": "pick"
    },
    // X01 ruling_conflict：doubt=src_code_conflict（cv#938）；人裁的机器不能降，单列出卡；另收旧人裁绑丢、旧裁字与本格字对不上（锚点漂移，human_unbound，原落 L04；A23 11-07）
    "ruling_conflict": {
        "code": "X01",
        "category": "review",
        "route": "human",
        "label": "裁定有冲突",
        "hint": "之前的裁定和码表（或新证据）不一致，请看图再定",
        "ui": "pick"
    },
    // X02 vision_flagged：vision_check v=wrong 捞回（doubt vision_flag）
    "vision_flagged": {
        "code": "X02",
        "category": "review",
        "route": "human",
        "label": "看图觉得不对",
        "hint": "模型看图认为放行的字可能不对，请确认",
        "ui": "pick"
    },
    // X07 ai_pin_alone：doubt ai_pin_alone（CV4 写；evidence.ai_pin_alone、pin_basis 供审页显示）
    "ai_pin_alone": {
        "code": "X07",
        "category": "review",
        "route": "human",
        "label": "AI钉无第二证据",
        "hint": "夹注半格只有 AI 级钉、没有第二个独立证据（用户 12-10「C 全放开」口径），退待审，请人看图定字",
        "ui": "pick"
    },
    // X03 machine_changed：机器推翻最新人裁（book-text 现文是人裁的字、本轮机器改了）进复审；单上 recheck=true 且 note 以「机器改判」开头、含「推翻人裁」（老单「无人裁」复审格归 recheck）。11-05 起机器改字默认按最新结果进文本，不再复审（cv
    "machine_changed": {
        "code": "X03",
        "category": "review",
        "route": "human",
        "label": "机器改了字",
        "hint": "这一轮机器改了人工审定过的字，请确认",
        "ui": "pick"
    },
    // X06 evict_recheck：doubt 码 evict_review（cv seed_admit 撤库重审闸，库内刻例审阅卡上人点了撤库），且不在切分线核无误清单里，也没有别的切坏证据（并格、碎片、jiazhu_uneven）。原归 seg_defect 细分 evict_review：撤库的理由多半是库例标错字或切坏，不是这一格的框坏；去向是库线复核（全唐文 w24 061–072：seg_defect 34 格里 13 格是它，11 格机器＝参校、分 ≥0.97）
    "evict_recheck": {
        "code": "X06",
        "category": "review",
        "route": "human",
        "label": "撤库复核",
        "hint": "这一格对应的库例被人点过「撤库」，放行后又退回待审；请比当年撤的库标与现字：同＝撤错，恢复库例；异＝撤对，只放行现字",
        "ui": "confirm"
    },
    // X05 reader_report：不由管线判出；`guji pending readers` 把意见池里待定的读者改字意见开成条目（src=human:reader），直接写这个原因（反馈与校对合并 P2，2026-12-10）
    "reader_report": {
        "code": "X05",
        "category": "review",
        "route": "human",
        "label": "读者提出",
        "hint": "读者认为这里的字不对（卡上带读者建议的字），请照书影核定",
        "ui": "pick"
    },
    // A01 anchor_miss：收尾流水线按格级对照表（旧 ★main→新包）挪锚：旧格挂有标点／专名锚点，对照表里是「删」、IoU 低未配上，或挪过去后 auto_remap --cell-map 校验不过（字变了、专名被拆开）；写在新格（删的写在同页最近的新格）
    "anchor_miss": {
        "code": "A01",
        "category": "anchor",
        "route": "deferred",
        "label": "标点专名要重挂",
        "hint": "这一格的字已定，重跑后它挂的标点或专名没能按格号对照挪过来，点校时重挂",
        "ui": "page"
    },
    // A02 add_del：格级对照表里「新增」的格，或紧邻「删」格的新格，且所在句挂有标点／专名
    "add_del": {
        "code": "A02",
        "category": "anchor",
        "route": "deferred",
        "label": "增删格处重挂",
        "hint": "重跑后这里多了或少了格，附近的标点、专名要按新格重挂",
        "ui": "page"
    },
    // A03 anchor_drift：auto_remap 挪锚后 book-text 格式检查报「其他标点」漂移告警（local_check --dev），且 auto_remap 解释不了（不是对齐后 +1 这类）
    "anchor_drift": {
        "code": "A03",
        "category": "anchor",
        "route": "deferred",
        "label": "标点位置存疑",
        "hint": "标点已按格号挪过来，但位置可能偏了，点校时看一眼",
        "ui": "confirm"
    },
    // X99 unknown：以上都不中，或历史数据推不出原因；新数据出现即报警、补规则
    "unknown": {
        "code": "X99",
        "category": "review",
        "route": "human",
        "label": "原因不明",
        "hint": "系统没能确定这一格为什么待审，请照书影核定",
        "ui": "pick"
    }
} as const;
export const REASON_CATEGORIES: Record<string, string> = {
    "segmentation": "切分位置",
    "occlusion": "遮挡",
    "group": "形近字组",
    "hard_pair": "极难形近",
    "near_form": "形近护栏",
    "variant": "异体",
    "glyph_lib": "字形库",
    "reference": "参校本缺位",
    "mismatch": "与参校本不一致",
    "review": "复审与其他",
    "anchor": "标点专名重挂",
    "stage": "管线缺件",
    "table": "表格格"
};
/** 旧名 → 新名（2026-11-06 Sheldon 定：P01 ref_replaced→ref_ocr_diff「识别字与参校本对位时就不同」，P02 ref_mismatch→ref_final_diff「对位一致、最后定字与参校本不同」）。读旧单时先换成新名 */
export const PENDING_REASON_RENAMED: Record<string, PendingReason> = {
    "ref_replaced": "ref_ocr_diff",
    "ref_mismatch": "ref_final_diff",
    "group_form_open": "variant_form_open",
    "recheck": "unknown"
};
export const REASON_ROUTES: Record<string, string> = {
    "human": "一定人审",
    "llm": "大模型统一过一遍（只收 high，其余回人审）",
    "algo": "先改算法，改完剩下的并入 llm",
    "deferred": "留到标点、专名阶段"
};
export type PendingReason = keyof typeof PENDING_REASONS;
export type ReasonSpec = (typeof PENDING_REASONS)[PendingReason];
export const UNKNOWN_REASON: PendingReason = 'unknown';
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
export function parseReason(v: unknown): PendingReason {
    if (typeof v !== 'string') return UNKNOWN_REASON;
    if (has(PENDING_REASONS, v)) return v as PendingReason;
    if (has(PENDING_REASON_RENAMED, v)) return PENDING_REASON_RENAMED[v];
    return UNKNOWN_REASON;
}
export function reasonSpec(v: unknown): ReasonSpec {
    return PENDING_REASONS[parseReason(v)];
}
