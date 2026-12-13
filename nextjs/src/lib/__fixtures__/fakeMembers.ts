/**
 * 成员库替身（MEMBERS_STORE）：把「旧 KV 形状的成员记录」（键 member:<邮箱>，值 JSON）当底，实现 edge-functions/api/members-store.js 的接口。
 * 规则抄 Worker members.ts（tokenVersion、移除、改角色）：边缘测试只验「边缘怎么调、返回怎么用」，规则本身由 Worker 的测试管。
 */
type Kv = { get(k: string, t?: string): Promise<unknown>; put(k: string, v: string): Promise<unknown> };
const RANK: Record<string, number> = { reader: 1, reviewer: 2, editor: 3, admin: 4 };
const key = (email: string) => `member:${email}`;

export function membersOver(kv: Kv) {
    const read = async (email: string): Promise<Record<string, unknown> | null> => {
        const v = await kv.get(key(email), 'json');
        return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
    };
    const write = (email: string, rec: Record<string, unknown>) => kv.put(key(email), JSON.stringify(rec));
    return {
        async get(email: string) { return read(email); },
        async setNickname(email: string, nickname: string | null) {
            const cur = await read(email);
            if (!cur || cur._deleted) return null;
            const next = { ...cur };
            if (nickname) next.nickname = nickname; else delete next.nickname;
            await write(email, next);
            return next;
        },
        async setRole(email: string, role: string, { actor, keepVersion = false }: { actor: string; keepVersion?: boolean }) {
            const cur = await read(email);
            const now = Math.floor(Date.now() / 1000);
            const tv0 = Number.isInteger(cur?.tokenVersion) ? (cur!.tokenVersion as number) : 0;
            const keep = keepVersion && !!cur && cur.verified === true && !cur._deleted && tv0 > 0 && (RANK[role] ?? 0) >= (RANK[cur.role as string] ?? 0);
            const rec: Record<string, unknown> = {
                role, joinedAt: cur?.joinedAt ?? now, invitedBy: actor, updatedAt: now, tokenVersion: keep ? tv0 : tv0 + 1,
                ...(cur?.verified === true ? { verified: true } : {}),
                ...(cur?.uid ? { uid: cur.uid } : {}), ...(cur?.code ? { code: cur.code } : {}), ...(cur?.nickname ? { nickname: cur.nickname } : {}),
            };
            await write(email, rec);
            return { action: cur ? 'updated' : 'created', member: rec };
        },
        async remove(email: string, actor: string) {
            const cur = await read(email);
            if (!cur) return null;
            await write(email, { ...cur, _deleted: true, tokenVersion: (Number.isInteger(cur.tokenVersion) ? (cur.tokenVersion as number) : 0) + 1, deletedAt: Math.floor(Date.now() / 1000), deletedBy: actor });
            return { action: 'removed' };
        },
    };
}
