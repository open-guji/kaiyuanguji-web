'use client';

/**
 * 頂部查字條：一個輸入框 ＋「部件」選擇器（按筆畫分組，點一個部件就加進輸入框並檢索，Tab 呼出）。
 * 輸入框認：一個字或幾個部件字（拆分樹檢索）、U+6B77、五筆倉頡碼、IDS、Z 號。解析在 ZiDictionary 的 search。
 */
import { useEffect, useRef, useState } from 'react';
import { PART_GROUPS } from '@/lib/zi/parts.generated';

const MAX_STROKE = Math.max(...PART_GROUPS.map(([s]) => s));

export function PartPicker({ onPick, onClose }: { onPick: (ch: string) => void; onClose: () => void }) {
    const [q, setQ] = useState('');
    const ref = useRef<HTMLInputElement>(null);
    useEffect(() => ref.current?.focus(), []);
    const n = q.trim();
    const secs = /^\d+$/.test(n) ? PART_GROUPS.filter(([s]) => String(s) === n) : [];
    return (
        <div role="dialog" aria-label="部件" className="absolute left-0 right-0 top-full z-30 mt-1 max-h-[60vh] overflow-y-auto rounded-lg border border-border bg-white p-3 shadow-lg">
            <div className="mb-2 flex items-baseline justify-between">
                <h3 className="font-medium">部件 <small className="font-normal text-secondary">按筆畫查詢</small></h3>
                <button type="button" onClick={onClose} className="text-sm text-secondary hover:text-ink">關閉</button>
            </div>
            <input
                ref={ref}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}
                inputMode="numeric"
                placeholder={`輸入筆畫數，如 3（1–${MAX_STROKE}）`}
                aria-label="輸入部件筆畫數"
                className="mb-2 w-full rounded border border-border px-2.5 py-1.5 text-sm outline-none focus:border-vermilion"
            />
            {!n ? <p className="text-sm text-secondary">輸入筆畫數即可查看部件</p>
                : !/^\d+$/.test(n) ? <p className="text-sm text-secondary">請輸入數字</p>
                : !secs.length ? <p className="text-sm text-secondary">沒有 {n} 畫的部件</p>
                : secs.map(([stroke, groups]) => (
                    <div key={stroke}>
                        <div className="mb-1 text-[13px] font-medium text-secondary">{stroke} 畫</div>
                        {groups.map(([name, chars]) => (
                            <div key={name} className="mb-1.5 flex gap-2">
                                <span className="w-8 shrink-0 pt-1 text-xs text-secondary">{name}</span>
                                <span className="flex flex-wrap gap-1">
                                    {[...chars].map((c) => (
                                        <button key={c} type="button" data-ch={c} onClick={() => onPick(c)} className="h-9 min-w-9 rounded border border-border px-1 text-xl hover:border-vermilion hover:text-vermilion">{c}</button>
                                    ))}
                                </span>
                            </div>
                        ))}
                    </div>
                ))}
        </div>
    );
}

export default function SearchBar({ onSearch, value, onValue }: { onSearch: (q: string) => void; value: string; onValue: (v: string) => void }) {
    const [open, setOpen] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
        document.addEventListener('click', away);
        return () => document.removeEventListener('click', away);
    }, []);
    return (
        <div ref={box} className="relative">
            <form role="search" className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setOpen(false); onSearch(value); }}>
                <div className="relative min-w-0 flex-1">
                    <input
                        value={value}
                        onChange={(e) => onValue(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); setOpen(true); }
                            else if (e.key === 'Escape') setOpen(false);
                        }}
                        placeholder="輸入漢字、部件（如 日月）、U+碼位、五筆倉頡碼；Tab 呼出部件"
                        aria-label="查字"
                        className="w-full rounded-md border border-border bg-white py-2 pl-3 pr-20 text-base text-ink outline-none focus:border-vermilion"
                    />
                    <div className="absolute inset-y-0 right-1 flex items-center gap-1">
                        {value && <button type="button" aria-label="清空" onClick={() => onValue('')} className="px-1.5 text-secondary hover:text-ink">×</button>}
                        <button type="button" aria-expanded={open} aria-label="展開部件" onClick={() => setOpen(!open)} className="rounded px-2 py-1 text-sm text-secondary hover:bg-black/5 hover:text-ink">部件 ▾</button>
                    </div>
                </div>
                <button type="submit" className="shrink-0 rounded-md bg-vermilion px-4 text-white hover:bg-vermilion/90">查</button>
            </form>
            {open && <PartPicker onClose={() => setOpen(false)} onPick={(c) => { const v = `${value}${c}`; onValue(v); setOpen(false); onSearch(v); }} />}
        </div>
    );
}
