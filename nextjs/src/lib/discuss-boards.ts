/**
 * 討論區的板塊（12-11 Sheldon 定：功能建議、資源信息、問題反饋、其他，四個；不再有「全部板塊」）。
 *
 * 反饋的存儲類型（後端 type）不動：bug／resource／suggestion 三類各歸一個板塊，
 * 其餘（舊的 other、不認識的類型）一律歸「其他」。「想參與」（contact）後端永遠不公開，不會出現在板塊裏。
 * 板塊 id 沿用存儲類型的名字，舊鏈接 /discuss?board=bug 等照樣有效；舊的 board=all／board=1（全部板塊）落到討論區首頁。
 */
export interface Board { id: string; label: string; hint: string }

export const BOARDS: Board[] = [
    { id: 'suggestion', label: '功能建議', hint: '希望網站增加或改進的功能' },
    { id: 'resource', label: '資源信息', hint: '可用的底本、影像、數據等資源線索' },
    { id: 'bug', label: '問題反饋', hint: '書名、作者等內容有誤，或功能出了問題（帶書的會同時出現在那本書的元數據討論裏）' },
    { id: 'other', label: '其他', hint: '不屬於以上幾類' },
];

const MAIN = new Set(BOARDS.map((b) => b.id).filter((id) => id !== 'other'));

/** 一條反饋（按存儲類型）歸哪個板塊 */
export function boardOf(type: string | undefined): string {
    return type && MAIN.has(type) ? type : 'other';
}

export const boardLabel = (type: string | undefined): string => BOARDS.find((b) => b.id === boardOf(type))!.label;
