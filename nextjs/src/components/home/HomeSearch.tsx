'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useSiteT } from '@/i18n/use-site-t';
import SearchSuggest from '@/components/common/SearchSuggest';
import { useFulltextStatus } from '@/components/fulltext/use-fulltext-status';

/**
 * 首屏大检索框。正文搜索开着时并排两个按钮：「搜书目」（主按钮，回车即它，去 /book-index?q=）
 * 与「搜正文」（去正文搜索 /search?q=）；没开时只有原来的「搜索」。
 * action／formAction 兜底：JS 未加载时表单照样 GET 到对应页。
 * 边输边出候选（overview#342）：调同站 /api/search，不引 book-index-ui，首页不变重。
 */
export default function HomeSearch() {
  const router = useRouter();
  const t = useSiteT();
  const [query, setQuery] = useState('');
  const text = useFulltextStatus() === true;
  // 点了哪个按钮（个别环境的 submit 事件不带 submitter）
  const clicked = useRef<string | null>(null);

  const handleSearch = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const kind = ((e.nativeEvent as SubmitEvent).submitter as HTMLElement | null)?.dataset.kind ?? clicked.current ?? 'meta';
    clicked.current = null;
    const q = query.trim();
    if (kind === 'text') router.push(q ? `/search?q=${encodeURIComponent(q)}` : '/search');
    else router.push(q ? `/book-index?q=${encodeURIComponent(q)}` : '/book-index');
  };

  return (
    <form className="home-search" action="/book-index" method="get" role="search" onSubmit={handleSearch}>
      <svg className="home-search-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
        <circle cx="11" cy="11" r="6.5" />
        <path d="M16 16l4.5 4.5" />
      </svg>
      <SearchSuggest
        className="home-search-field"
        value={query}
        onChange={setQuery}
        placeholder={text ? t('home.search.placeholderBoth') : t('home.search.placeholder')}
        aria-label={t('home.search.aria')}
      />
      <div className="home-search-btns">
        <button type="submit" className="og-btn" data-kind="meta" formAction="/book-index" onClick={() => { clicked.current = 'meta'; }} title={text ? t('home.search.hintMeta') : undefined}>
          {text ? t('home.search.submitMeta') : t('home.search.submit')}
        </button>
        {text && (
          <button type="submit" className="og-btn og-btn-2" data-kind="text" formAction="/search" onClick={() => { clicked.current = 'text'; }} title={t('home.search.hintText')}>
            {t('home.search.submitText')}
          </button>
        )}
      </div>
    </form>
  );
}
