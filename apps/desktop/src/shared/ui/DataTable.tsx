import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ScrollableContent } from "../virtual/ScrollableContent";
import { Pagination } from "./Pagination";
import styles from "./DataTable.module.scss";

export type DataTableColumn<T> = {
  key: string;
  header: ReactNode;
  render: (row: T) => ReactNode;
  title?: (row: T) => string | undefined;
  className?: string;
  sticky?: "right";
};

type DataTableProps<T> = {
  rows: T[];
  columns: DataTableColumn<T>[];
  rowKey: (row: T) => string | number;
  minWidth?: number | string;
  emptyText?: ReactNode;
  /** Opt in to stable historical pages; change the key when the query or viewing session changes. */
  historyScope?: string;
};

export function DataTable<T>(props: DataTableProps<T>) {
  const [pageSize, setPageSize] = useState(20);
  return <PaginatedDataTable key={props.historyScope} {...props} pageSize={pageSize} setPageSize={setPageSize} />;
}

function PaginatedDataTable<T>({ rows, columns, rowKey, minWidth, emptyText = t("暂无数据"), historyScope, pageSize, setPageSize }: DataTableProps<T> & {
  pageSize: number;
  setPageSize: (size: number) => void;
}) {
  const [page, setPage] = useState(1);
  const [historicalRows, setHistoricalRows] = useState<T[] | null>(null);
  // New calls can move the live window forward, but cannot make it smaller.
  // A successful shorter result indicates that the previous snapshot is obsolete.
  const historyCleared = historicalRows !== null && rows.length < historicalRows.length;
  const tableRows = useMemo(() => {
    if (historicalRows === null || historyCleared) return rows;
    // Pin row order, not the state of calls still present in the live window.
    const currentByKey = new Map(rows.map((row) => [rowKey(row), row] as const));
    const updated = historicalRows.map((row) => currentByKey.get(rowKey(row)) ?? row);
    return updated.some((row, index) => row !== historicalRows[index]) ? updated : historicalRows;
  }, [historicalRows, historyCleared, rows, rowKey]);
  useLayoutEffect(() => {
    // A row that later leaves the live window keeps its latest observed fields.
    if (historicalRows !== null && !historyCleared && tableRows !== historicalRows) {
      setHistoricalRows(tableRows);
    }
  }, [historicalRows, historyCleared, tableRows]);
  const visiblePage = historyCleared ? 1 : page;
  const pageCount = Math.max(1, Math.ceil(tableRows.length / pageSize));
  useEffect(() => {
    if (historyCleared) {
      setHistoricalRows(null);
      setPage(1);
    } else if (page > pageCount) {
      setPage(pageCount);
    }
  }, [historyCleared, page, pageCount]);
  const pageRows = useMemo(() => tableRows.slice((visiblePage - 1) * pageSize, visiblePage * pageSize), [visiblePage, pageSize, tableRows]);
  const changePage = (nextPage: number) => {
    if (nextPage === 1) setHistoricalRows(null);
    else if (historyScope !== undefined && visiblePage === 1) setHistoricalRows(rows);
    setPage(nextPage);
  };
  return <div className={styles.root}>
    <div className={styles.tableRegion}>
      <ScrollableContent horizontal className={[styles.viewport, tableRows.length === 0 ? styles.emptyViewport : ""].filter(Boolean).join(" ")} viewportClassName={styles.tableViewport} contentClassName={styles.tableContent} scrollbarInsetTop="33px">
        <table className={styles.table} style={{ minWidth }}>
        <thead><tr>{columns.map((column) => <th key={column.key} className={columnClass(column)}>{column.header}</th>)}</tr></thead>
        <PageBody page={page} pageSize={pageSize}>{pageRows.map((row) => <tr key={rowKey(row)}>{columns.map((column) => <td key={column.key} className={columnClass(column)} title={column.title?.(row)}>{column.render(row)}</td>)}</tr>)}</PageBody>
        </table>
      </ScrollableContent>
      {tableRows.length === 0 && <div className={styles.emptyState}>{emptyText}</div>}
    </div>
    <Pagination page={visiblePage} pageCount={pageCount} pageSize={pageSize} total={tableRows.length} onPageChange={changePage} onPageSizeChange={(nextPageSize) => {
      if (nextPageSize === pageSize) return;
      setPageSize(nextPageSize);
      changePage(1);
    }} />
  </div>;
}

function columnClass<T>(column: DataTableColumn<T>) {
  return [column.className, column.sticky === "right" ? styles.stickyRight : ""].filter(Boolean).join(" ") || undefined;
}

function PageBody({ page, pageSize, children }: { page: number; pageSize: number; children: ReactNode }) {
  const body = useRef<HTMLTableSectionElement>(null);
  useLayoutEffect(() => {
    // Only the page identity, not a data refresh or the current column, should affect reading position.
    const viewport = body.current?.closest<HTMLElement>(`.${styles.tableViewport}`);
    if (viewport) viewport.scrollTop = 0;
  }, [page, pageSize]);
  return <tbody ref={body}>{children}</tbody>;
}
