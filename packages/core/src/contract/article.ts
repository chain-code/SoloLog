/** WEB-01 已审阅的站点输入。route 是公开路由，不接受原件路径或原始 front matter。 */
export interface PublicArticle {
  id?: string;
  route: string;
  title: string;
  body: string;
  section?: boolean;
  weight?: number;
  special?: boolean;
  flat?: boolean;
  collapse?: boolean;
  bookHidden?: boolean;
  bookSearchExclude?: boolean;
  bookToc?: boolean;
  private?: boolean;
  inherited?: boolean;
  draft?: boolean;
  state?: "draft" | "archived";
}

