import { useLayoutEffect, useRef, type MouseEvent } from "react";
import controls from "./Controls.module.scss";
import { Icon } from "./Icon";
import { chevronDoubleLeftIcon, chevronDoubleRightIcon, chevronLeftIcon, chevronRightIcon } from "./icons";
import { Select } from "./Select";
import { TooltipTrigger } from "./TooltipTrigger";
import styles from "./Pagination.module.scss";

export function Pagination({ page, pageCount, pageSize, total, pageSizes = [20, 50, 100], onPageChange, onPageSizeChange }: {
  page: number;
  pageCount: number;
  pageSize: number;
  total: number;
  pageSizes?: number[];
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
}) {
  const disabledPrevious = page <= 1;
  const disabledNext = page >= pageCount;
  const pageIndicator = useRef<HTMLSpanElement>(null);
  const focusPageAfterChange = useRef(false);

  const navigate = (event: MouseEvent<HTMLButtonElement>, target: number) => {
    // At a boundary the activated button becomes disabled. Keep keyboard users
    // in the pager without moving focus after pointer or background changes.
    focusPageAfterChange.current = event.detail === 0
      && document.activeElement === event.currentTarget
      && (target === 1 || target === pageCount);
    onPageChange(target);
  };
  useLayoutEffect(() => {
    if (!focusPageAfterChange.current) return;
    focusPageAfterChange.current = false;
    pageIndicator.current?.focus({ preventScroll: true });
  }, [page]);

  return <div className={styles.root}>
    <span>{t("共 {count} 条", { count: total })}</span>
    <div className={styles.controls}>
      <div className={styles.pageSize}><Select ariaLabel={t("每页条数")} describeSelectedValue value={String(pageSize)} options={pageSizes.map((size) => ({ value: String(size), label: t("{count} 条/页", { count: size }) }))} onChange={(value) => onPageSizeChange(Number(value))} /></div>
      <span ref={pageIndicator} tabIndex={-1}>{t("第 {page} / {count} 页", { page, count: pageCount })}</span>
      <TooltipTrigger label={t("第一页")}><button className={controls.iconButton} aria-label={t("第一页")} disabled={disabledPrevious} onClick={(event) => navigate(event, 1)}><Icon icon={chevronDoubleLeftIcon} size="1.1em" /></button></TooltipTrigger>
      <TooltipTrigger label={t("上一页")}><button className={controls.iconButton} aria-label={t("上一页")} disabled={disabledPrevious} onClick={(event) => navigate(event, page - 1)}><Icon icon={chevronLeftIcon} size="1.1em" /></button></TooltipTrigger>
      <TooltipTrigger label={t("下一页")}><button className={controls.iconButton} aria-label={t("下一页")} disabled={disabledNext} onClick={(event) => navigate(event, page + 1)}><Icon icon={chevronRightIcon} size="1.1em" /></button></TooltipTrigger>
      <TooltipTrigger label={t("最后一页")}><button className={controls.iconButton} aria-label={t("最后一页")} disabled={disabledNext} onClick={(event) => navigate(event, pageCount)}><Icon icon={chevronDoubleRightIcon} size="1.1em" /></button></TooltipTrigger>
    </div>
  </div>;
}
