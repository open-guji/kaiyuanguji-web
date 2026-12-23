-- 查询函数。psql -v schema=search_new -f functions.sql（与 schema.sql 同一个 schema）
\if :{?schema}
\else
\set schema search_new
\endif
SET search_path = :"schema", public;

-- 查询串 → tsquery：中文段 1 字取单字，≥2 字取全部相邻二字（AND）；拉丁词／拼音取前缀（:*）。
-- pfx 非空时给每个词元加前缀（书名字数桶，如 '05|'）。无可用词元返回 NULL。
CREATE OR REPLACE FUNCTION q2tsq(q text, pfx text DEFAULT '') RETURNS tsquery LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE parts text[] := '{}'; m text; i int;
BEGIN
  FOR m IN SELECT (regexp_matches(lower(q), '[\u3400-\u9fff\uf900-\ufaff\U00020000-\U0003ffff]+|[0-9a-z]+', 'g'))[1] LOOP
    IF m ~ '^[0-9a-z]+$' THEN parts := parts || (quote_literal(pfx || m) || ':*');
    ELSIF char_length(m) = 1 THEN parts := parts || quote_literal(pfx || m);
    ELSE FOR i IN 1 .. char_length(m) - 1 LOOP parts := parts || quote_literal(pfx || substr(m, i, 2)); END LOOP;
    END IF;
  END LOOP;
  IF cardinality(parts) = 0 THEN RETURN NULL; END IF;
  RETURN array_to_string(parts, ' & ')::tsquery;
END $$;

-- 查询串 → 「书名以它开头」的 tsquery：取查询里第一段中文的前 2 字（1 字查询取 1 字），对应入库时的 '^' 开头词元；拉丁／拼音查询返回 NULL（不分先后）
CREATE OR REPLACE FUNCTION q2head(q text) RETURNS tsquery LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE m text;
BEGIN
  m := (regexp_match(lower(q), '[\u3400-\u9fff\uf900-\ufaff\U00020000-\U0003ffff]+'))[1];
  IF m IS NULL THEN RETURN NULL; END IF;
  RETURN quote_literal('^' || left(m, 2))::tsquery;
END $$;

-- 一行 → 对外 hit（字段同 Meili 返回的卡片字段）；with_descr=true 时带简介原文（search-api 据此裁片段、加高亮）
CREATE OR REPLACE FUNCTION hit_json(d search_doc, with_descr bool) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object('id', d.id, 'type', d.kind, 'is_draft', false, 'title', d.title,
           'author', d.author, 'dynasty', d.dynasty, 'classification', coalesce(d.classification, ''),
           'loss_status', d.loss_status, 'subtype', d.subtype,
           'has_text', d.has_text, 'has_image', d.has_image, 'has_collated', d.has_collated,
           '_descr', CASE WHEN with_descr THEN d.descr END) || coalesce(d.payload, '{}'))
$$;

-- 一个索引的一次搜索，对应 Meili 的 rankingRules（attribute → title_chars↑ → completeness↓）：
--   段 1 书名命中、段 2 其他名称字段（作者／别名／版本／馆藏／拼音）命中、段 3 只有简介命中（works／books）。
--   每段先数（封顶 1001），需要时才取页；total 封顶 1000（Meili 的 estimatedTotalHits 也只到 maxTotalHits）。
--   热门词（书名段 >1000 条）且按相关度排时，书名段按字数桶从短到长逐桶取，每桶是小集合，结果与全排一致。
-- 筛选参数：数组＝取值之一（空串表示「该字段为空」）；NULL＝不筛。p_sort ∈ era:asc|desc、title:asc|desc 或 NULL。
-- 加了 p_flags 参数：旧签名要先删，否则新旧两个重载并存、同样的 12 参调用会二义
DROP FUNCTION IF EXISTS search_one(text,text,int,int,text[],text[],text[],bool,bool,bool,text,text);
CREATE OR REPLACE FUNCTION search_one(p_kind text, p_q text, p_limit int DEFAULT 20, p_offset int DEFAULT 0,
  p_dynasty text[] DEFAULT NULL, p_class text[] DEFAULT NULL, p_loss text[] DEFAULT NULL,
  p_has_text bool DEFAULT NULL, p_has_image bool DEFAULT NULL, p_has_collated bool DEFAULT NULL,
  p_office text DEFAULT NULL, p_sort text DEFAULT NULL, p_flags jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE tq tsquery := q2tsq(p_q); hq tsquery := q2head(p_q); ph int; need int := p_offset + p_limit;
        got int := 0; n int; b int; btq tsquery; acc jsonb := '[]'; part jsonb;
BEGIN
  IF tq IS NULL THEN RETURN jsonb_build_object('hits', '[]'::jsonb, 'estimatedTotalHits', 0); END IF;

  -- 段 1：书名
  SELECT count(*) INTO n FROM (SELECT 1 FROM search_doc d WHERE d.kind = p_kind AND d.title_tsv @@ tq
      AND (p_dynasty IS NULL OR d.dynasty = ANY (p_dynasty))
        AND (p_class IS NULL OR coalesce(d.classification, '') = ANY (p_class))
        AND (p_loss IS NULL OR coalesce(d.loss_status, '') = ANY (p_loss))
        AND (p_has_text IS NULL OR d.has_text = p_has_text) AND (p_has_image IS NULL OR d.has_image = p_has_image)
        AND (p_has_collated IS NULL OR d.has_collated = p_has_collated)
        AND (p_flags IS NULL OR d.payload @> p_flags)
        AND (p_office IS NULL OR d.office_ids @> ARRAY[p_office]) LIMIT 1001) x;
  IF n > 1000 AND p_sort IS NULL THEN
    -- 先取「书名以查询词开头」的（ph=0），再取其余（ph=1）；每一轮内部按字数桶从短到长
    FOR ph IN 0..1 LOOP
    CONTINUE WHEN ph = 0 AND hq IS NULL;
    b := 1;
    WHILE jsonb_array_length(acc) < need AND b <= 40 LOOP
      btq := q2tsq(p_q, lpad(b::text, 2, '0') || '|');
      SELECT coalesce(jsonb_agg(hit_json(d.r, false) ORDER BY d.rn), '[]') INTO part FROM (
        SELECT d AS r, row_number() OVER (ORDER BY d.completeness DESC, d.id) rn FROM search_doc d
        WHERE d.kind = p_kind AND d.title_bkt @@ btq
          AND (hq IS NULL OR (d.title_tsv @@ hq) = (ph = 0))
          AND (p_dynasty IS NULL OR d.dynasty = ANY (p_dynasty))
        AND (p_class IS NULL OR coalesce(d.classification, '') = ANY (p_class))
        AND (p_loss IS NULL OR coalesce(d.loss_status, '') = ANY (p_loss))
        AND (p_has_text IS NULL OR d.has_text = p_has_text) AND (p_has_image IS NULL OR d.has_image = p_has_image)
        AND (p_has_collated IS NULL OR d.has_collated = p_has_collated)
        AND (p_flags IS NULL OR d.payload @> p_flags)
        AND (p_office IS NULL OR d.office_ids @> ARRAY[p_office])
        ORDER BY d.completeness DESC, d.id LIMIT need - jsonb_array_length(acc)) d;
      acc := acc || part; b := b + 1;
    END LOOP;
    END LOOP;
  ELSIF n > 0 THEN
    SELECT coalesce(jsonb_agg(hit_json(d.r, false) ORDER BY d.rn), '[]') INTO acc FROM (
      SELECT d AS r, row_number() OVER (ORDER BY
               CASE WHEN p_sort = 'era:asc' THEN d.era_rank END ASC, CASE WHEN p_sort = 'era:desc' THEN d.era_rank END DESC,
               CASE WHEN p_sort = 'title:asc' THEN d.title_sort END ASC, CASE WHEN p_sort = 'title:desc' THEN d.title_sort END DESC,
               CASE WHEN d.title_tsv @@ hq THEN 0 ELSE 1 END, d.title_chars, d.completeness DESC, d.id) rn
      FROM search_doc d WHERE d.kind = p_kind AND d.title_tsv @@ tq
        AND (p_dynasty IS NULL OR d.dynasty = ANY (p_dynasty))
        AND (p_class IS NULL OR coalesce(d.classification, '') = ANY (p_class))
        AND (p_loss IS NULL OR coalesce(d.loss_status, '') = ANY (p_loss))
        AND (p_has_text IS NULL OR d.has_text = p_has_text) AND (p_has_image IS NULL OR d.has_image = p_has_image)
        AND (p_has_collated IS NULL OR d.has_collated = p_has_collated)
        AND (p_flags IS NULL OR d.payload @> p_flags)
        AND (p_office IS NULL OR d.office_ids @> ARRAY[p_office])
      ORDER BY rn LIMIT need) d;
  END IF;
  got := n;

  -- 段 2：其他名称字段
  IF got < 1001 THEN
    SELECT count(*) INTO n FROM (SELECT 1 FROM search_doc d WHERE d.kind = p_kind AND d.name_tsv @@ tq AND NOT d.title_tsv @@ tq
        AND (p_dynasty IS NULL OR d.dynasty = ANY (p_dynasty))
        AND (p_class IS NULL OR coalesce(d.classification, '') = ANY (p_class))
        AND (p_loss IS NULL OR coalesce(d.loss_status, '') = ANY (p_loss))
        AND (p_has_text IS NULL OR d.has_text = p_has_text) AND (p_has_image IS NULL OR d.has_image = p_has_image)
        AND (p_has_collated IS NULL OR d.has_collated = p_has_collated)
        AND (p_flags IS NULL OR d.payload @> p_flags)
        AND (p_office IS NULL OR d.office_ids @> ARRAY[p_office]) LIMIT 1001 - got) x;
    IF n > 0 AND got < need THEN
      SELECT coalesce(jsonb_agg(hit_json(d.r, false) ORDER BY d.rn), '[]') INTO part FROM (
        SELECT d AS r, row_number() OVER (ORDER BY
                 CASE WHEN p_sort = 'era:asc' THEN d.era_rank END ASC, CASE WHEN p_sort = 'era:desc' THEN d.era_rank END DESC,
               CASE WHEN p_sort = 'title:asc' THEN d.title_sort END ASC, CASE WHEN p_sort = 'title:desc' THEN d.title_sort END DESC,
               d.title_chars + 0, d.completeness DESC, d.id) rn
        FROM search_doc d WHERE d.kind = p_kind AND d.name_tsv @@ tq AND NOT d.title_tsv @@ tq
          AND (p_dynasty IS NULL OR d.dynasty = ANY (p_dynasty))
        AND (p_class IS NULL OR coalesce(d.classification, '') = ANY (p_class))
        AND (p_loss IS NULL OR coalesce(d.loss_status, '') = ANY (p_loss))
        AND (p_has_text IS NULL OR d.has_text = p_has_text) AND (p_has_image IS NULL OR d.has_image = p_has_image)
        AND (p_has_collated IS NULL OR d.has_collated = p_has_collated)
        AND (p_flags IS NULL OR d.payload @> p_flags)
        AND (p_office IS NULL OR d.office_ids @> ARRAY[p_office])
        ORDER BY rn LIMIT need - got) d;
      acc := acc || part;
    END IF;
    got := got + n;
  END IF;

  -- 段 3：只有简介命中（works／books）；段内超过 1000 条时不排序，按存储顺序取
  IF got < 1001 AND p_kind IN ('work', 'book') AND p_office IS NULL THEN
    SELECT count(*) INTO n FROM (SELECT 1 FROM search_doc d WHERE d.kind = p_kind AND d.desc_tsv @@ tq AND NOT d.name_tsv @@ tq
        AND (p_dynasty IS NULL OR d.dynasty = ANY (p_dynasty))
        AND (p_class IS NULL OR coalesce(d.classification, '') = ANY (p_class))
        AND (p_loss IS NULL OR coalesce(d.loss_status, '') = ANY (p_loss))
        AND (p_has_text IS NULL OR d.has_text = p_has_text) AND (p_has_image IS NULL OR d.has_image = p_has_image)
        AND (p_has_collated IS NULL OR d.has_collated = p_has_collated)
        AND (p_flags IS NULL OR d.payload @> p_flags)
        AND (p_office IS NULL OR d.office_ids @> ARRAY[p_office]) LIMIT 1001 - got) x;
    IF n > 0 AND got < need THEN
      SELECT coalesce(jsonb_agg(hit_json(d.r, true) ORDER BY d.rn), '[]') INTO part FROM (
        SELECT d AS r, row_number() OVER (ORDER BY
                 CASE WHEN p_sort = 'era:asc' THEN d.era_rank END ASC, CASE WHEN p_sort = 'era:desc' THEN d.era_rank END DESC,
                 CASE WHEN p_sort = 'title:asc' THEN d.title_sort END ASC, CASE WHEN p_sort = 'title:desc' THEN d.title_sort END DESC,
                 CASE WHEN n + got <= 1000 THEN d.title_chars END, CASE WHEN n + got <= 1000 THEN d.completeness END DESC) rn
        FROM search_doc d WHERE d.kind = p_kind AND d.desc_tsv @@ tq AND NOT d.name_tsv @@ tq
          AND (p_dynasty IS NULL OR d.dynasty = ANY (p_dynasty))
        AND (p_class IS NULL OR coalesce(d.classification, '') = ANY (p_class))
        AND (p_loss IS NULL OR coalesce(d.loss_status, '') = ANY (p_loss))
        AND (p_has_text IS NULL OR d.has_text = p_has_text) AND (p_has_image IS NULL OR d.has_image = p_has_image)
        AND (p_has_collated IS NULL OR d.has_collated = p_has_collated)
        AND (p_flags IS NULL OR d.payload @> p_flags)
        AND (p_office IS NULL OR d.office_ids @> ARRAY[p_office])
        ORDER BY rn LIMIT need - got) d;
      acc := acc || part;
    END IF;
    got := got + n;
  END IF;

  SELECT coalesce(jsonb_agg(e ORDER BY i), '[]') INTO part
    FROM jsonb_array_elements(acc) WITH ORDINALITY t(e, i) WHERE i > p_offset AND i <= need;
  RETURN jsonb_build_object('hits', part, 'estimatedTotalHits', least(got, 1000));
END $$;
ALTER FUNCTION search_one(text,text,int,int,text[],text[],text[],bool,bool,bool,text,text,jsonb) SET plan_cache_mode = force_custom_plan;

-- 模糊补充（sheldon 11-23 定）：精确命中太少时，补出「差一两个字」的相近名字（错别字、漏字也能搜到）。
-- 做法：把查询里的汉字去重成字集，候选＝书名含其中任一字、字数在查询字数 -1…+2 的行（走 title_tsv 的单字词元，GIN）；
-- 相似度＝共有字数 / max(查询字数, 书名字数)，≥ 0.5 且不是精确命中（精确命中由 search_one 负责）才算；按相似度、完整度排。
-- 只处理 2–12 个汉字的查询；其余返回空。由 search-api 在精确命中不足时单独调用，失败／超时不影响精确结果。
DROP FUNCTION IF EXISTS search_fuzzy(text,text,int,text[],text[],text[],bool,bool,bool,text);
CREATE OR REPLACE FUNCTION search_fuzzy(p_kind text, p_q text, p_limit int DEFAULT 20,
  p_dynasty text[] DEFAULT NULL, p_class text[] DEFAULT NULL, p_loss text[] DEFAULT NULL,
  p_has_text bool DEFAULT NULL, p_has_image bool DEFAULT NULL, p_has_collated bool DEFAULT NULL,
  p_office text DEFAULT NULL, p_flags jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE chars text[]; nq int; tq tsquery; exact tsquery := q2tsq(p_q); res jsonb;
BEGIN
  SELECT coalesce(array_agg(DISTINCT m[1]), '{}') INTO chars
    FROM regexp_matches(p_q, '[㐀-鿿豈-﫿\U00020000-\U0003ffff]', 'g') m;
  nq := cardinality(chars);
  IF nq < 2 OR nq > 12 THEN RETURN jsonb_build_object('hits', '[]'::jsonb); END IF;
  SELECT array_to_string(array_agg(quote_literal(c)), ' | ')::tsquery INTO tq FROM unnest(chars) c;
  SELECT coalesce(jsonb_agg(hit_json(s.r, false) ORDER BY s.rn), '[]') INTO res FROM (
    SELECT t.r, row_number() OVER (ORDER BY t.sim DESC, t.comp DESC, t.id) rn FROM (
    SELECT d AS r, d.id, d.completeness AS comp,
           (SELECT count(*) FROM unnest(chars) c WHERE strpos(d.title, c) > 0)::float
             / greatest(nq, char_length(d.title)) AS sim
    FROM search_doc d
    WHERE d.kind = p_kind AND d.title_tsv @@ tq
      AND d.title_chars BETWEEN nq - 1 AND nq + 2
      AND (exact IS NULL OR NOT d.title_tsv @@ exact)
      AND (p_dynasty IS NULL OR d.dynasty = ANY (p_dynasty))
      AND (p_class IS NULL OR coalesce(d.classification, '') = ANY (p_class))
      AND (p_loss IS NULL OR coalesce(d.loss_status, '') = ANY (p_loss))
      AND (p_has_text IS NULL OR d.has_text = p_has_text) AND (p_has_image IS NULL OR d.has_image = p_has_image)
      AND (p_has_collated IS NULL OR d.has_collated = p_has_collated)
        AND (p_flags IS NULL OR d.payload @> p_flags)
      AND (p_office IS NULL OR d.office_ids @> ARRAY[p_office])
    ) t WHERE t.sim >= 0.5 ORDER BY t.sim DESC, t.comp DESC, t.id LIMIT p_limit
  ) s;
  RETURN jsonb_build_object('hits', res);
END $$;
ALTER FUNCTION search_fuzzy(text,text,int,text[],text[],text[],bool,bool,bool,text,jsonb) SET plan_cache_mode = force_custom_plan;

-- ───────── 书目按作品折叠版本（2026-12，sheldon 定）─────────
-- 版本（book）靠 payload->>'work_id' 归到作品；没有作品页的版本，work_id 是它自己的 id（独立版本）。
-- 由 search-api 的 catalog 查询调用：先 search_one('work') 取作品页，不够再 catalog_extras 补「只有版本命中」的作品，
-- 最后 catalog_versions 一次取这一页各作品的前 N 个版本。

-- 一批作品 id → { 作品id: { total: 版本总数, hits: [前 p_per 个版本] } }。
-- 版本排序：自己命中查询的（name_tsv，含版本说明／馆藏）在前，其次可阅读、有影印，最后刊刻年代由早到晚；hit 字段标出是否命中。
CREATE OR REPLACE FUNCTION catalog_versions(p_ids text[], p_q text, p_per int DEFAULT 3) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT coalesce(jsonb_object_agg(g.wid, jsonb_build_object('total', g.total, 'hits', coalesce(g.hits, '[]'::jsonb))), '{}'::jsonb)
  FROM (
    SELECT t.wid, max(t.total) AS total,
           jsonb_agg(hit_json(t.r, false) || jsonb_build_object('hit', t.hit) ORDER BY t.rn) FILTER (WHERE t.rn <= p_per) AS hits
    FROM (
      SELECT d AS r, d.payload->>'work_id' AS wid,
             (q.tq IS NOT NULL AND d.name_tsv @@ q.tq) AS hit,
             count(*) OVER (PARTITION BY d.payload->>'work_id') AS total,
             row_number() OVER (PARTITION BY d.payload->>'work_id' ORDER BY
               (q.tq IS NOT NULL AND d.name_tsv @@ q.tq) DESC,
               -- 「有文本」按站内或站外任一算（线上原本 has_text 就是这个口径）；之前读 payload 的 has_site_text 永远是空，现在字段有值了，
               -- 不能再单独把它放前面，否则只有站外文本的版本会掉到后面（12-23 定：这次不动排序）。
               (coalesce((d.payload->>'has_site_text')::bool, false) OR coalesce((d.payload->>'has_ext_text')::bool, false) OR coalesce(d.has_text, false)) DESC,
               coalesce(d.has_image, false) DESC,
               CASE WHEN jsonb_typeof(d.payload->'sort_year') = 'number' THEN (d.payload->>'sort_year')::numeric END NULLS LAST,
               d.id) AS rn
      FROM search_doc d, (SELECT q2tsq(p_q) AS tq) q
      WHERE d.kind = 'book' AND d.payload->>'work_id' = ANY (p_ids)
    ) t
    GROUP BY t.wid
  ) g
$$;

-- 「只有版本命中」的作品：版本的书名／版本说明／馆藏命中查询，而作品自己（书名／名称／简介）没命中。
-- 返回 { total, items: [{ wid, work: <作品 hit 或 null（没有作品页）> }] }，按版本完整度、书名字数排；total 封顶 1000。
-- 筛选：朝代／有文本／有影印按版本；部类／存佚按作品（没有作品页的独立版本不满足部类／存佚筛选）。
DROP FUNCTION IF EXISTS catalog_extras(text,int,int,text[],text[],text[],bool,bool,bool);
CREATE OR REPLACE FUNCTION catalog_extras(p_q text, p_limit int, p_offset int,
  p_dynasty text[] DEFAULT NULL, p_class text[] DEFAULT NULL, p_loss text[] DEFAULT NULL,
  p_has_text bool DEFAULT NULL, p_has_image bool DEFAULT NULL, p_has_collated bool DEFAULT NULL, p_flags jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE tq tsquery := q2tsq(p_q); res jsonb;
BEGIN
  IF tq IS NULL OR p_has_collated IS NOT NULL THEN RETURN jsonb_build_object('total', 0, 'items', '[]'::jsonb); END IF;
  SELECT jsonb_build_object('total', least(coalesce(max(x.cnt), 0), 1000),
           'items', coalesce(jsonb_agg(jsonb_build_object('wid', x.wid,
                      'work', (SELECT hit_json(w, false) FROM search_doc w WHERE w.kind = 'work' AND w.id = x.wid)) ORDER BY x.rn)
                    FILTER (WHERE x.rn > p_offset AND x.rn <= p_offset + p_limit), '[]'::jsonb))
    INTO res
    FROM (
      SELECT c.wid, count(*) OVER () AS cnt, row_number() OVER (ORDER BY c.comp DESC, c.tc, c.wid) AS rn
      FROM (
        SELECT b.payload->>'work_id' AS wid, max(b.completeness) AS comp, min(b.title_chars) AS tc
        FROM search_doc b
        WHERE b.kind = 'book' AND b.name_tsv @@ tq AND coalesce(b.payload->>'work_id', '') <> ''
          AND (p_dynasty IS NULL OR b.dynasty = ANY (p_dynasty))
          AND (p_has_text IS NULL OR b.has_text = p_has_text) AND (p_has_image IS NULL OR b.has_image = p_has_image)
          AND (p_flags IS NULL OR b.payload @> p_flags)
        GROUP BY 1
      ) c
      WHERE NOT EXISTS (SELECT 1 FROM search_doc w WHERE w.kind = 'work' AND w.id = c.wid
                          AND (w.title_tsv @@ tq OR w.name_tsv @@ tq OR w.desc_tsv @@ tq))
        AND ((p_class IS NULL AND p_loss IS NULL) OR EXISTS (SELECT 1 FROM search_doc w WHERE w.kind = 'work' AND w.id = c.wid
               AND (p_class IS NULL OR coalesce(w.classification, '') = ANY (p_class))
               AND (p_loss IS NULL OR coalesce(w.loss_status, '') = ANY (p_loss))))
    ) x;
  RETURN res;
END $$;
