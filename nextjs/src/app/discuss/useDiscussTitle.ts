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
    useEffect(() => { document.title = `${convert(text)} - ${SITE_NAME}`; }, [text, convert]);
}
