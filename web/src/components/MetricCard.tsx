import type { ReactNode } from 'react';
import { Tag, Tooltip } from 'antd';
import { InfoCircleOutlined } from '@ant-design/icons';
import { useI18n } from '../i18n';

export interface MetricCardProps {
  label: string;
  value: string;
  subtitle?: string;
  exactTooltip?: string;
  highlight?: boolean;
  badge?: string;
  badgeColor?: string;
  helpText?: string;
  loading?: boolean;
  extra?: ReactNode;
}

export function MetricCard({
  label,
  value,
  subtitle,
  exactTooltip,
  highlight = false,
  badge,
  badgeColor,
  helpText,
  loading = false,
  extra,
}: MetricCardProps) {
  const { t } = useI18n();
  const valueNode = (
    <div className="icps-metric-value tabular-nums">
      {loading ? t('common.loading') : value}
    </div>
  );

  return (
    <div
      className={`icps-metric-card${highlight ? ' is-highlight' : ''}`}
      data-testid="metric-card"
    >
      <div className="icps-metric-top">
        <span className="icps-metric-label">
          {label}
          {helpText ? (
            <Tooltip title={helpText}>
              <InfoCircleOutlined className="icps-help-icon" />
            </Tooltip>
          ) : null}
        </span>
        {badge ? (
          <Tag
            color={badgeColor ?? (highlight ? 'blue' : 'default')}
            style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px', paddingInline: 6 }}
          >
            {badge}
          </Tag>
        ) : null}
      </div>

      {exactTooltip && !loading ? (
        <Tooltip title={exactTooltip}>{valueNode}</Tooltip>
      ) : (
        valueNode
      )}

      {subtitle ? <div className="icps-metric-sub">{subtitle}</div> : null}
      {extra}
    </div>
  );
}
