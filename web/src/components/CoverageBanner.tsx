import { Button, Space, Tag, Typography } from 'antd';
import { ExclamationCircleOutlined, ClockCircleOutlined } from '@ant-design/icons';
import type { CoverageSegment, CoverageSource } from '../api/types';
import { type MessageKey, useI18n } from '../i18n';
import { analyzeCoverage, formatBeijingDateTime } from '../utils/time';

export interface CoverageBannerProps {
  coverage?: CoverageSegment[];
  detailRequired?: boolean;
  onAlignToWholeHours?: () => void;
  extraNote?: string;
}

const SOURCE_META: Record<CoverageSource, { labelKey: MessageKey; color: string }> = {
  detail: { labelKey: 'coverage.source.detail', color: 'green' },
  hourly: { labelKey: 'coverage.source.hourly', color: 'blue' },
  unavailable: { labelKey: 'coverage.source.unavailable', color: 'orange' },
};

export function CoverageBanner({
  coverage,
  detailRequired = false,
  onAlignToWholeHours,
  extraNote,
}: CoverageBannerProps) {
  const { t } = useI18n();
  const analysis = analyzeCoverage(coverage);

  if ((!coverage || coverage.length === 0) && !extraNote) {
    return null;
  }

  const hasWarning =
    analysis.hasUnavailable || (detailRequired && analysis.detailUnavailableOnly);

  return (
    <div
      className={`icps-coverage-bar${hasWarning ? ' has-warning' : ''}`}
      data-testid="coverage-banner"
    >
      <Space size={6} wrap align="center">
        {hasWarning ? (
          <ExclamationCircleOutlined className="icps-warning-text" />
        ) : (
          <ClockCircleOutlined style={{ color: 'var(--vp-c-text-2)' }} />
        )}
        <Typography.Text strong style={{ fontSize: 12 }}>
          {t('coverage.title')}
        </Typography.Text>
        {coverage && coverage.length > 0 ? (
          coverage.map((seg, idx) => {
            const meta = SOURCE_META[seg.source];
            return (
              <Tag
                key={`${seg.source}-${seg.start}-${seg.end}-${idx}`}
                color={meta.color}
                style={{ marginInlineEnd: 0, fontSize: 11 }}
              >
                {t(meta.labelKey)}: {formatBeijingDateTime(seg.start, false)} ~{' '}
                {formatBeijingDateTime(seg.end, false)}
              </Tag>
            );
          })
        ) : (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t('coverage.empty')}
          </Typography.Text>
        )}

        {analysis.hasUnavailable ? (
          <Typography.Text className="icps-warning-text" style={{ fontSize: 12 }}>
            {t('coverage.unavailableWarning')}
          </Typography.Text>
        ) : null}

        {detailRequired && analysis.detailUnavailableOnly ? (
          <Typography.Text className="icps-warning-text" style={{ fontSize: 12 }}>
            {t('coverage.detailUnavailableWarning')}
          </Typography.Text>
        ) : null}

        {analysis.hasUnavailable && onAlignToWholeHours ? (
          <Button
            size="small"
            type="link"
            style={{ padding: 0, height: 'auto' }}
            onClick={onAlignToWholeHours}
          >
            {t('coverage.alignWholeHours')}
          </Button>
        ) : null}

        {extraNote ? (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {extraNote}
          </Typography.Text>
        ) : null}
      </Space>
    </div>
  );
}
