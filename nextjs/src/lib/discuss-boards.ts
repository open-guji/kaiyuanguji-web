/**
 * 讨论区的板块（12-11 Sheldon 定：功能建议、资源信息、问题反馈、其他，四个；不再有「全部板块」）。
 *
 * 反馈的存储类型（后端 type）不动：bug／resource／suggestion 三类各归一个板块，
 * 其余（旧的 other、不认识的类型）一律归「其他」。「想参与」（contact）后端永远不公开，不会出现在板块里。
 * 板块 id 沿用存储类型的名字，旧链接 /discuss?board=bug 等照样有效；旧的 board=all／board=1（全部板块）落到讨论区首页。
 */
export interface Board { id: string; label: string; hint: string }

export const BOARDS: Board[] = [
    { id: 'suggestion', label: '功能建议', hint: '希望网站增加或改进的功能' },
    { id: 'resource', label: '资源信息', hint: '可用的底本、影像、数据等资源线索' },
    { id: 'bug', label: '问题反馈', hint: '书名、作者等内容有误，或功能出了问题（带书的会同时出现在那本书的元数据讨论里）' },
    { id: 'other', label: '其他', hint: '不属于以上几类' },
];

const MAIN = new Set(BOARDS.map((b) => b.id).filter((id) => id !== 'other'));

/** 一条反馈（按存储类型）归哪个板块 */
export function boardOf(type: string | undefined): string {
    return type && MAIN.has(type) ? type : 'other';
}

export const boardLabel = (type: string | undefined): string => BOARDS.find((b) => b.id === boardOf(type))!.label;
