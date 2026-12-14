import { useI18n } from '../i18n';

export interface MetricProgressBarProps {
  percent: number | null | undefined;
  variant?: 'default' | 'memory' | 'bandwidth';
  ariaLabel: string;
}

export function MetricProgressBar({
  percent,
  variant = 'default',
  ariaLabel,
}: MetricProgressBarProps) {
  const { t } = useI18n();
  if (percent === null || percent === undefined || !Number.isFinite(percent)) {
    return (
      <div
        className="icps-progress-track is-missing"
        data-state="missing"
        aria-label={t('common.progressMissingAria', { label: ariaLabel })}
      />
    );
  }

  const clamped = Math.min(100, Math.max(0, percent));
  let fillClass = 'is-normal';
  if (clamped >= 90) {
    fillClass = 'is-high';
  } else if (clamped >= 70) {
    fillClass = 'is-warn';
  } else if (variant === 'memory') {
    fillClass = 'is-memory';
  } else if (variant === 'bandwidth') {
    fillClass = 'is-bandwidth';
  }

  return (
    <div
      className="icps-progress-track"
      role="progressbar"
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Number(clamped.toFixed(1))}
      data-state="observed"
    >
      <div className={`icps-progress-fill ${fillClass}`} style={{ width: `${clamped}%` }} />
    </div>
  );
}
