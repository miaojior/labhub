import { Button, Select, Space, Typography } from 'antd';
import { LeftOutlined, RightOutlined } from '@ant-design/icons';
import { useI18n } from '../i18n';

export interface PaginationBarProps {
  offset: number;
  limit: number;
  rowCount: number;
  nextOffset?: number;
  loading?: boolean;
  limitOptions?: number[];
  onPrev: () => void;
  onNext: () => void;
  onResetFirst?: () => void;
  onLimitChange?: (limit: number) => void;
  note?: string;
}

/**
 * Honest cursor-offset pagination aligned with panel/openapi.yaml (`limit`, `offset`, `next_offset`).
 * Never fabricates a total row count because OpenAPI does not return `total`.
 */
export function PaginationBar({
  offset,
  limit,
  rowCount,
  nextOffset,
  loading = false,
  limitOptions = [50, 100, 200, 500, 1000],
  onPrev,
  onNext,
  onResetFirst,
  onLimitChange,
  note,
}: PaginationBarProps) {
  const { t } = useI18n();
  const hasPrev = offset > 0;
  const hasNext = nextOffset !== undefined;
  const rangeText =
    rowCount === 0
      ? t('pagination.empty')
      : t(hasNext ? 'pagination.rangeMore' : 'pagination.rangeEnd', {
          start: offset + 1,
          end: offset + rowCount,
          count: rowCount,
        });

  return (
    <div className="icps-pagination-bar" data-testid="pagination-bar">
      <Space size={8} wrap>
        <Typography.Text type="secondary" style={{ fontSize: 12 }} className="tabular-nums">
          {rangeText}
        </Typography.Text>
        {note ? (
          <Typography.Text type="warning" style={{ fontSize: 12 }}>
            {note}
          </Typography.Text>
        ) : null}
      </Space>

      <Space size={8} wrap>
        {onLimitChange ? (
          <Space size={4}>
            <span style={{ fontSize: 12 }}>{t('pagination.perPage')}</span>
            <Select
              size="small"
              value={limit}
              style={{ width: 92 }}
              disabled={loading}
              onChange={onLimitChange}
              options={limitOptions.map((n) => ({
                label: t('units.itemsPerPage', { count: n }),
                value: n,
              }))}
            />
          </Space>
        ) : null}

        {hasPrev && onResetFirst ? (
          <Button size="small" disabled={loading} onClick={onResetFirst}>
            {t('pagination.first')}
          </Button>
        ) : null}

        <Button
          size="small"
          icon={<LeftOutlined />}
          disabled={!hasPrev || loading}
          onClick={onPrev}
        >
          {t('pagination.prev')}
        </Button>
        <Button size="small" disabled={!hasNext || loading} onClick={onNext}>
          {t('pagination.next')} <RightOutlined />
        </Button>
      </Space>
    </div>
  );
}
