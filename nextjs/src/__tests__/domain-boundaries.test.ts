/**
 * 领域边界 lint（拆包评估 §四）：网站代码按领域放，领域之间不互相伸手。
 *
 * 目录约定：
 *   src/features/<领域>/   领域私有的组件、lib、测试（read、book-index、proofing、feedback、home、tools、api）
 *   src/app/<路由>/        Next 路由，只做薄的一层；路由归属领域见下面 ROUTE_DOMAIN
 *   src/{components,lib,i18n,types}/   共享：被两个以上领域用到的才放这里
 *
 * 规则（没有例外清单，违反就红）：
 *   1. 共享代码不能 import features／app；
 *      （middleware.ssr.ts 是边缘入口，要把各领域的路径规则接在一起，不受规则约束，但别人不能 import 它）
 *   2. feature 不能 import app，也不能 import 别的 feature；
 *   3. 路由只能 import 自己领域的 feature（或共享）；路由之间不互相 import。
 * 想复用别的领域的东西：说明它其实是共享的，把它挪到 components／lib 里；别开口子。
 * 搬文件的步骤见 docs/开发流程.md 第 6 节。
 */
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { dirname, join, normalize, relative } from 'node:path';

const SRC = join(process.cwd(), 'src');

/** 路由目录 → 领域（没列的路由是独立小页面，不归任何领域，也不能引用任何 feature） */
const ROUTE_DOMAIN: Record<string, string> = {
    read: 'read',
    proofing: 'proofing',
    feedback: 'feedback',
    catalog: 'catalog',
    item: 'book-index',
    'book-index': 'book-index',
    search: 'book-index',
    account: 'account',
    api: 'api',
    tools: 'tools',
    'page.tsx': 'home', // 首页 app/page.tsx
};

function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) {
            if (name === 'node_modules' || name === '__tests__') continue;
            walk(full, out);
        } else if (/\.(ts|tsx|mjs)$/.test(name) && !/\.test\.(ts|tsx|mjs)$/.test(name)) out.push(full);
    }
    return out;
}

const SPEC = /(?:from|import|require)\s*\(?\s*['"]((?:@\/|\.{1,2}\/)[^'"]+)['"]/g;

function resolveSpec(from: string, spec: string): string | null {
    const base = spec.startsWith('@/') ? join(SRC, spec.slice(2)) : normalize(join(dirname(from), spec));
    for (const c of [base, `${base}.ts`, `${base}.tsx`, `${base}.mjs`, join(base, 'index.ts'), join(base, 'index.tsx')]) {
        if (existsSync(c) && statSync(c).isFile()) return c;
    }
    return null;
}

type Layer = { kind: 'entry' } | { kind: 'feature'; domain: string } | { kind: 'app'; domain: string | null } | { kind: 'shared' };

function layerOf(file: string): Layer {
    const parts = relative(SRC, file).split(/[\\/]/);
    if (parts[0] === 'features') return { kind: 'feature', domain: parts[1] };
    if (parts[0] === 'app') return { kind: 'app', domain: ROUTE_DOMAIN[parts[1]] ?? null };
    if (parts[0] === 'middleware.ssr.ts') return { kind: 'entry' };
    return { kind: 'shared' };
}

describe('领域边界 lint', () => {
    const violations: string[] = [];
    for (const file of walk(SRC)) {
        const from = layerOf(file);
        const text = readFileSync(file, 'utf8');
        for (const m of text.matchAll(SPEC)) {
            const target = resolveSpec(file, m[1]);
            if (!target) continue;
            const to = layerOf(target);
            let why = '';
            if (from.kind === 'entry') continue;
            if (to.kind === 'entry') why = '入口文件不能被引用';
            else if (from.kind === 'shared' && to.kind !== 'shared') why = '共享代码不能引用 features／app';
            else if (from.kind === 'feature' && to.kind === 'app') why = 'feature 不能引用 app';
            else if (from.kind === 'feature' && to.kind === 'feature' && from.domain !== to.domain) why = `feature 之间不互相引用（${from.domain} → ${to.domain}）`;
            else if (from.kind === 'app' && to.kind === 'feature' && from.domain !== to.domain) why = `路由只能引用自己领域的 feature（${from.domain ?? '无领域'} → ${to.domain}）`;
            else if (from.kind === 'app' && to.kind === 'app' && from.domain !== to.domain && from.domain && to.domain) why = `路由之间不互相引用（${from.domain} → ${to.domain}）`;
            if (why) violations.push(`${relative(SRC, file)} → ${relative(SRC, target)}：${why}`);
        }
    }
    it('没有越界引用', () => {
        expect(violations).toEqual([]);
    });
});
