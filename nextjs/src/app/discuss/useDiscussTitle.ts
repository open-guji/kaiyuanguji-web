import { useEffect } from 'react';
import { useConvert } from 'book-index-ui';
import { SITE_NAME } from '@/lib/constants';

/**
 * 討論區標籤頁標題：不再一律叫「討論區」，帶上具體在看什麼（書名、冊、板塊）。
 * parts 從具體到籠統，如 ['書名', '冊 04', '文本討論']；末尾固定接「討論區」與站名。
 * 繁體源文本，按用戶偏好經 convert 轉簡體（書名等數據原樣進 convert，和頁內標題同一口徑）。
 * 服務端 metadata 只出通用「討論區」，這裏在客戶端接手（水合後 effect 才寫，不會被蓋回）。
 */
export function useDiscussTitle(parts: (string | undefined)[]): void {
    const { convert } = useConvert();
    const text = [...parts.filter((p): p is string => !!p), '討論區'].join(' · ');
    useEffect(() => {
        const want = `${convert(text)} - ${SITE_NAME}`;
        document.title = want;
        // 首屏水合時 Next 會把 <head> 的 <title> 寫回服務端的通用標題（測試站實測：首頁、板塊頁停在「討論區」），
        // 所以盯一小會兒，被改回去就再寫一次；書內頁因書名異步到達，碰巧晚於水合才沒被蓋
        const el = document.querySelector('title');
        if (!el) return;
        const mo = new MutationObserver(() => { if (document.title !== want) document.title = want; });
        mo.observe(el, { childList: true, characterData: true, subtree: true });
        const stop = setTimeout(() => mo.disconnect(), 4000);
        return () => { clearTimeout(stop); mo.disconnect(); };
    }, [text, convert]);
}
