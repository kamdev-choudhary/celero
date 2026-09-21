import type { InfiniteData, PagingOptions, QueryFunctionContext } from "./types.js";

/**
 * Marks "there is no further page in this direction".
 *
 * A distinct sentinel rather than `undefined`, because `undefined` is a
 * perfectly normal first cursor — most cursor APIs send no cursor at all on
 * the first request — and conflating the two would make page one look like
 * the end of the list.
 */
export const NO_MORE_PAGES = Symbol.for("celero.noMorePages");

/** The cursor for the page after the last one loaded. */
export function nextPageParam<TData, TPageParam>(
  data: InfiniteData<TData, TPageParam> | undefined,
  options: PagingOptions<TData, TPageParam>,
): TPageParam | typeof NO_MORE_PAGES {
  if (!data || data.pages.length === 0) return options.initialPageParam;

  const lastPage = data.pages[data.pages.length - 1] as TData;
  const lastParam = data.pageParams[data.pageParams.length - 1] as TPageParam;
  const next = options.getNextPageParam(lastPage, data.pages, lastParam);

  return next === null || next === undefined ? NO_MORE_PAGES : next;
}

/** The cursor for the page before the first one loaded. */
export function previousPageParam<TData, TPageParam>(
  data: InfiniteData<TData, TPageParam> | undefined,
  options: PagingOptions<TData, TPageParam>,
): TPageParam | typeof NO_MORE_PAGES {
  if (!options.getPreviousPageParam || !data || data.pages.length === 0) return NO_MORE_PAGES;

  const firstPage = data.pages[0] as TData;
  const firstParam = data.pageParams[0] as TPageParam;
  const previous = options.getPreviousPageParam(firstPage, data.pages, firstParam);

  return previous === null || previous === undefined ? NO_MORE_PAGES : previous;
}

/** True when another page can be loaded forward. */
export function hasNextPage<TData, TPageParam>(
  data: InfiniteData<TData, TPageParam> | undefined,
  options: PagingOptions<TData, TPageParam>,
): boolean {
  return nextPageParam(data, options) !== NO_MORE_PAGES;
}

/** True when another page can be loaded backward. */
export function hasPreviousPage<TData, TPageParam>(
  data: InfiniteData<TData, TPageParam> | undefined,
  options: PagingOptions<TData, TPageParam>,
): boolean {
  return previousPageParam(data, options) !== NO_MORE_PAGES;
}

/** Appends or prepends a page, honouring `maxPages`. */
export function addPage<TData, TPageParam>(
  data: InfiniteData<TData, TPageParam> | undefined,
  page: TData,
  param: TPageParam,
  direction: "forward" | "backward",
  maxPages: number | undefined,
): InfiniteData<TData, TPageParam> {
  const pages = data ? [...data.pages] : [];
  const pageParams = data ? [...data.pageParams] : [];

  if (direction === "backward") {
    pages.unshift(page);
    pageParams.unshift(param);
  } else {
    pages.push(page);
    pageParams.push(param);
  }

  // Dropping from the far end keeps memory bounded on very long lists.
  if (maxPages && pages.length > maxPages) {
    if (direction === "backward") {
      pages.length = maxPages;
      pageParams.length = maxPages;
    } else {
      pages.splice(0, pages.length - maxPages);
      pageParams.splice(0, pageParams.length - maxPages);
    }
  }

  return { pages, pageParams };
}

/** Builds the query function that loads one page and folds it into the set. */
export function infiniteQueryFn<TData, TPageParam>(
  options: PagingOptions<TData, TPageParam>,
  current: () => InfiniteData<TData, TPageParam> | undefined,
  direction: "forward" | "backward",
  param: TPageParam,
): (context: QueryFunctionContext<TPageParam>) => Promise<InfiniteData<TData, TPageParam>> {
  return async (context) => {
    const page = (await options.queryFn({ ...context, pageParam: param, direction })) as TData;
    return addPage(current(), page, param, direction, options.maxPages);
  };
}
