/**
 * 全文搜索（S-1，docs/architecture.md 6.1、6.2 节）的数据。
 * 路径都相对 docs/，用 / 分隔。
 */

/** 一篇文章里命中的一个小节 */
export interface SearchSection {
  /** 小节标题；第一个标题之前的内容为空串 */
  heading: string;
  /** 第几个这个文字的标题（界面按它在大纲里找锚点，滚到那个小节） */
  headingNo: number;
  /** 命中处的一段上下文 */
  snippet: string;
  /** 关键字在 snippet 里的位置 [开始, 结束) */
  ranges: Array<[number, number]>;
}

/** 全文搜索的一条结果：按文章合并，取得分最高的几个小节 */
export interface SearchHit {
  path: string;
  title: string;
  private: boolean;
  /** 标题命中：排在只有正文命中的前面（S-1） */
  titleHit: boolean;
  score: number;
  sections: SearchSection[];
}

/** 索引的状态（S-1：第一次建的时候显示进度） */
export interface IndexStatus {
  ready: boolean;
  done: number;
  total: number;
  /** 建索引出错时的原因 */
  error?: string;
}
