import { Link } from 'react-router-dom';
import { Button, Tag, Tooltip, Typography } from 'antd';
import { ArrowRightOutlined, InfoCircleOutlined, ThunderboltOutlined } from '@ant-design/icons';
import type { OverviewGPU, OverviewServer } from '../api/types';
import { type TranslateFn, useI18n } from '../i18n';
import {
  formatBytesBigInt,
  formatBytesTiBBigInt,
  formatExactBytes,
  formatPercent,
  parseBigIntStrict,
} from '../utils/bigint';
import { summarizeServerDisk } from '../utils/diskSummary';
import { MetricProgressBar } from './MetricProgressBar';

export interface OverviewServerCardProps {
  server: OverviewServer;
  hostColumns: 1 | 2 | 3;
  isSingleColGpu: boolean;
  onNavigateResource: (path: string, serverId: string, gpuId?: string) => void;
}

function formatNullableBytes(value: string | null | undefined, t: TranslateFn): string {
  const parsed = parseBigIntStrict(value);
  if (parsed === null) {
    return t('common.missing');
  }
  return formatBytesBigInt(parsed);
}

function formatNullablePercent(value: number | null | undefined, t: TranslateFn): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return t('common.missing');
  }
  return formatPercent(value);
}

function metricAlertClass(percent: number | null | undefined): string {
  if (percent === null || percent === undefined || !Number.isFinite(percent)) {
    return '';
  }
  if (percent >= 90) {
    return ' is-high';
  }
  if (percent >= 70) {
    return ' is-warn';
  }
  return '';
}

function GpuOccupants({
  occupants,
  serverOnline,
}: {
  occupants: OverviewGPU['occupants'];
  serverOnline: boolean;
}) {
  const { t } = useI18n();
  let content;
  if (!serverOnline) {
    content = <span>{t('overviewCard.gpuOccupantsOffline')}</span>;
  } else if (!occupants) {
    content = <span>{t('overviewCard.gpuOccupantsUnavailable')}</span>;
  } else if (occupants.users.length === 0) {
    content = <span>{t('overviewCard.gpuOccupantsNone')}</span>;
  } else {
    content = (
      <>
        <ul
          className="icps-overview-gpu-user-list"
          aria-label={t('overviewCard.gpuOccupantsLabel')}
          role="list"
        >
          {occupants.users.map((user) => (
            <li key={user.uid} className="icps-overview-gpu-user">
              <strong>{user.username ?? `UID ${user.uid}`}</strong>
              <span className="tabular-nums">
                {user.memory_used_bytes === null
                  ? t('overviewCard.gpuOccupantsMemUnknown')
                  : formatNullableBytes(user.memory_used_bytes, t)}
              </span>
            </li>
          ))}
        </ul>
        {!occupants.complete && <span>{t('overviewCard.gpuOccupantsIncomplete')}</span>}
      </>
    );
  }
  return (
    <div className="icps-overview-gpu-occupants">
      <span className="icps-overview-gpu-metric-label">{t('overviewCard.gpuOccupantsLabel')}</span>
      {content}
    </div>
  );
}

function GpuCard({
  serverId,
  serverName,
  serverOnline,
  gpu,
  onNavigateResource,
}: {
  serverId: string;
  serverName: string;
  serverOnline: boolean;
  gpu: OverviewGPU;
  onNavigateResource: (path: string, serverId: string, gpuId?: string) => void;
}) {
  const { t } = useI18n();
  const hasIndex = gpu.index !== null && gpu.index !== undefined;
  const gpuIndexLabel = hasIndex ? `GPU ${gpu.index}` : t('overviewCard.gpuIndexUnknown');
  const gpuAriaPrefix = `${serverName} ${gpuIndexLabel} ${gpu.name}`;

  const memUsed = parseBigIntStrict(gpu.memory_used_bytes);
  const memTotal = parseBigIntStrict(gpu.memory_total_bytes);
  const memExactTip =
    memUsed !== null || memTotal !== null
      ? t('overviewCard.gpuMemExactTip', {
          used: formatExactBytes(memUsed),
          total: formatExactBytes(memTotal),
        })
      : undefined;

  const allMetricsMissing =
    gpu.memory_used_percent === null &&
    gpu.gpu_core_utilization_percent === null &&
    gpu.gpu_bandwidth_utilization_percent === null;

  const gpuCardClassName = [
    'icps-overview-gpu-card',
    allMetricsMissing ? 'is-missing' : '',
    !serverOnline ? 'is-offline' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={gpuCardClassName}
      data-testid={`overview-gpu-${serverId}-${gpu.gpu_id}`}
      data-resource-kind="gpu"
      data-gpu-telemetry={allMetricsMissing ? 'missing' : 'observed'}
    >
      <div
        className="icps-overview-gpu-head"
        data-testid={`overview-gpu-head-${serverId}-${gpu.gpu_id}`}
      >
        <div className="icps-overview-gpu-title">
          <span
            className={`icps-overview-gpu-index tabular-nums${hasIndex ? '' : ' is-unknown'}`}
          >
            {gpuIndexLabel}
          </span>
          <div className="icps-overview-gpu-identity">
            <span className="icps-overview-gpu-model icps-break-anywhere">
              {gpu.name}
            </span>
            <span className="icps-overview-gpu-meta-tags">
              {allMetricsMissing ? (
                <Tag
                  className="icps-overview-gpu-missing-tag"
                  style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px' }}
                >
                  {t('overviewCard.gpuMissingTag')}
                </Tag>
              ) : null}
            </span>
          </div>
        </div>
        <Button
          type="link"
          size="small"
          className="icps-overview-gpu-detail-btn"
          onClick={() => onNavigateResource('/gpu', serverId, gpu.gpu_id)}
        >
          <span>{t('overviewCard.gpuDetailButton')}</span>
          <ArrowRightOutlined aria-hidden="true" className="icps-overview-gpu-detail-icon" />
        </Button>
      </div>

      <div className="icps-overview-gpu-body">
        <div className="icps-overview-gpu-metrics">
          <div className="icps-overview-gpu-metric-item">
            <div className="icps-overview-gpu-metric-row tabular-nums">
              <Typography.Text type="secondary" className="icps-overview-gpu-metric-label">
                {t('overviewCard.gpuMemLabel')}
              </Typography.Text>
              <Tooltip title={memExactTip}>
                <span className="icps-overview-gpu-metric-value icps-break-anywhere">
                  <strong>{formatNullableBytes(gpu.memory_used_bytes, t)}</strong> /{' '}
                  {formatNullableBytes(gpu.memory_total_bytes, t)}
                  <Typography.Text
                    type={gpu.memory_used_percent === null ? 'secondary' : undefined}
                    className={`icps-overview-gpu-metric-pct${metricAlertClass(gpu.memory_used_percent)}`}
                  >
                    ({formatNullablePercent(gpu.memory_used_percent, t)})
                  </Typography.Text>
                </span>
              </Tooltip>
            </div>
            <MetricProgressBar
              percent={gpu.memory_used_percent}
              variant="memory"
              ariaLabel={t('overviewCard.gpuMemAria', { prefix: gpuAriaPrefix })}
            />
          </div>

          <div className="icps-overview-gpu-metric-item">
            <div className="icps-overview-gpu-metric-row tabular-nums">
              <Typography.Text type="secondary" className="icps-overview-gpu-metric-label">
                {t('overviewCard.gpuCoreLabel')}
              </Typography.Text>
              <Typography.Text
                strong={gpu.gpu_core_utilization_percent !== null}
                type={gpu.gpu_core_utilization_percent === null ? 'secondary' : undefined}
                className={`icps-overview-gpu-metric-value${metricAlertClass(gpu.gpu_core_utilization_percent)}`}
              >
                {formatNullablePercent(gpu.gpu_core_utilization_percent, t)}
              </Typography.Text>
            </div>
            <MetricProgressBar
              percent={gpu.gpu_core_utilization_percent}
              ariaLabel={t('overviewCard.gpuCoreAria', { prefix: gpuAriaPrefix })}
            />
          </div>

          <div className="icps-overview-gpu-metric-item">
            <div className="icps-overview-gpu-metric-row tabular-nums">
              <span className="icps-overview-gpu-metric-label-wrap">
                <Typography.Text type="secondary" className="icps-overview-gpu-metric-label">
                  {t('overviewCard.gpuBandwidthLabel')}
                </Typography.Text>
              </span>
              <Typography.Text
                strong={gpu.gpu_bandwidth_utilization_percent !== null}
                type={gpu.gpu_bandwidth_utilization_percent === null ? 'secondary' : undefined}
                className={`icps-overview-gpu-metric-value${metricAlertClass(gpu.gpu_bandwidth_utilization_percent)}`}
              >
                {formatNullablePercent(gpu.gpu_bandwidth_utilization_percent, t)}
              </Typography.Text>
            </div>
            <MetricProgressBar
              percent={gpu.gpu_bandwidth_utilization_percent}
              variant="bandwidth"
              ariaLabel={t('overviewCard.gpuBandwidthAria', { prefix: gpuAriaPrefix })}
            />
          </div>
        </div>

        <GpuOccupants occupants={gpu.occupants} serverOnline={serverOnline} />

      </div>
    </div>
  );
}

export function OverviewServerCard({
  server,
  hostColumns,
  isSingleColGpu,
  onNavigateResource,
}: OverviewServerCardProps) {
  const { t } = useI18n();
  const diskSummary = summarizeServerDisk(server);
  const diskHref = `/disk?server=${encodeURIComponent(server.server_id)}`;
  const diskExactTip =
    diskSummary.usedBytes !== null && diskSummary.totalBytes !== null
      ? t('overviewCard.memoryExactTip', {
          used: formatExactBytes(diskSummary.usedBytes),
          total: formatExactBytes(diskSummary.totalBytes),
        })
      : undefined;
  const hostGridClassName =
    hostColumns === 1
      ? 'icps-overview-host-grid is-single-col'
      : hostColumns === 2
        ? 'icps-overview-host-grid is-two-col'
        : 'icps-overview-host-grid';

  const memUsed = parseBigIntStrict(server.memory?.used_bytes);
  const memTotal = parseBigIntStrict(server.memory?.total_bytes);
  const memExactTip =
    memUsed !== null || memTotal !== null
      ? t('overviewCard.memoryExactTip', {
          used: formatExactBytes(memUsed),
          total: formatExactBytes(memTotal),
        })
      : undefined;

  return (
    <article
      className={`icps-overview-server-card${server.online ? '' : ' is-offline'}`}
      data-testid={`overview-server-${server.server_id}`}
    >
      <div className="icps-overview-server-head">
        <div className="icps-overview-server-identity">
          <div className="icps-overview-server-title-row">
            <h3 className="icps-overview-server-name">{server.display_name}</h3>
            <span className="icps-status-pill">
              <span
                className={`icps-dot ${server.online ? 'icps-dot-online' : 'icps-dot-offline'}`}
              />
              <span className={server.online ? 'icps-status-online' : 'icps-status-offline'}>
                {server.online ? t('common.online') : t('common.offline')}
              </span>
            </span>
          </div>
        </div>

        <div className="icps-overview-server-links">
          <Button
            size="small"
            type="link"
            icon={<ArrowRightOutlined />}
            onClick={() => onNavigateResource('/network', server.server_id)}
          >
            {t('nav.network')}
          </Button>
          <Button
            size="small"
            type="link"
            onClick={() => onNavigateResource('/gpu', server.server_id)}
          >
            {t('nav.gpu')}
          </Button>
          <Button
            size="small"
            type="link"
            onClick={() => onNavigateResource('/cpu', server.server_id)}
          >
            {t('nav.cpu')}
          </Button>
        </div>
      </div>

      {/* Host CPU + Memory + Disk */}
      <div
        className={hostGridClassName}
        data-testid={`overview-host-grid-${server.server_id}`}
        data-host-columns={String(hostColumns)}
      >
        <div className="icps-overview-subbox" data-testid={`overview-cpu-${server.server_id}`}>
          <div className="icps-overview-subbox-head">
            <span className="icps-overview-subbox-title">{t('overviewCard.cpuTitle')}</span>
          </div>

          {server.cpu ? (
            <>
              <div className="icps-overview-metric-main tabular-nums">
                <span className="icps-overview-big-value">
                  {formatNullablePercent(server.cpu.utilization_percent, t)}
                </span>
                {server.cpu.utilization_percent === null ? (
                  <Tag style={{ marginInlineEnd: 0 }}>{t('overviewCard.cpuNoValidCount')}</Tag>
                ) : null}
              </div>
              <MetricProgressBar
                percent={server.cpu.utilization_percent}
                ariaLabel={t('overviewCard.cpuAria', { server: server.display_name })}
              />
            </>
          ) : (
            <>
              <div className="icps-overview-metric-main">
                <Typography.Text type="secondary">{t('overviewCard.noValidSample')}</Typography.Text>
                <Tag style={{ marginInlineEnd: 0 }}>{t('common.missing')}</Tag>
              </div>
              <MetricProgressBar
                percent={null}
                ariaLabel={t('overviewCard.cpuAria', { server: server.display_name })}
              />
            </>
          )}
        </div>

        <div className="icps-overview-subbox" data-testid={`overview-memory-${server.server_id}`}>
          <div className="icps-overview-subbox-head">
            <span className="icps-overview-subbox-title">
              {t('overviewCard.memoryTitle')}
              <Tooltip title={t('overviewCard.memoryTooltip')}>
                <InfoCircleOutlined className="icps-help-icon" />
              </Tooltip>
            </span>
          </div>

          {server.memory ? (
            <>
              <div className="icps-overview-metric-main tabular-nums">
                <Tooltip title={memExactTip}>
                  <span className="icps-overview-big-value">
                    {formatNullableBytes(server.memory.used_bytes, t)} /{' '}
                    {formatNullableBytes(server.memory.total_bytes, t)}
                  </span>
                </Tooltip>
                <Typography.Text
                  strong={server.memory.used_percent !== null}
                  type={server.memory.used_percent === null ? 'secondary' : undefined}
                >
                  {formatNullablePercent(server.memory.used_percent, t)}
                </Typography.Text>
              </div>
              <MetricProgressBar
                percent={server.memory.used_percent}
                variant="memory"
                ariaLabel={t('overviewCard.memoryAria', { server: server.display_name })}
              />
            </>
          ) : (
            <>
              <div className="icps-overview-metric-main">
                <Typography.Text type="secondary">{t('overviewCard.noValidSample')}</Typography.Text>
                <Tag style={{ marginInlineEnd: 0 }}>{t('common.missing')}</Tag>
              </div>
              <MetricProgressBar
                percent={null}
                variant="memory"
                ariaLabel={t('overviewCard.memoryAria', { server: server.display_name })}
              />
            </>
          )}
        </div>
        <div
          className="icps-overview-subbox"
          data-testid={`overview-disk-${server.server_id}`}
        >
          <div className="icps-overview-subbox-head">
            <span className="icps-overview-subbox-title icps-overview-disk-title">
              <span>{t('overviewCard.diskTitle')}</span>
              <Tooltip title={t('overviewCard.diskTooltip')}>
                <InfoCircleOutlined className="icps-help-icon" style={{ marginLeft: 0 }} />
              </Tooltip>
              {diskSummary.hasPartialUnavailable ? (
                <Tag color="warning" style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px' }}>
                  {t('overviewCard.diskPartialUnavailable')}
                </Tag>
              ) : null}
            </span>
            <Link to={diskHref} className="icps-overview-inline-link">
              {t('nav.disk')}
            </Link>
          </div>

          {diskSummary.usedPercent !== null &&
          diskSummary.usedBytes !== null &&
          diskSummary.totalBytes !== null ? (
            <>
              <div className="icps-overview-metric-main tabular-nums">
                <Tooltip title={diskExactTip}>
                  <span
                    className="icps-overview-big-value"
                    data-testid={`overview-disk-capacity-${server.server_id}`}
                  >
                    {formatBytesTiBBigInt(diskSummary.usedBytes)} /{' '}
                    {formatBytesTiBBigInt(diskSummary.totalBytes)}
                  </span>
                </Tooltip>
                <Typography.Text
                  strong
                  data-testid={`overview-disk-percent-${server.server_id}`}
                >
                  {formatPercent(diskSummary.usedPercent)}
                </Typography.Text>
              </div>
              <MetricProgressBar
                percent={diskSummary.usedPercent}
                ariaLabel={t('overviewCard.diskAria', { server: server.display_name })}
              />
            </>
          ) : diskSummary.status === 'empty_snapshot' ? (
            <>
              <div className="icps-overview-metric-main tabular-nums">
                <Typography.Text type="secondary">{t('overviewCard.noCountableMounts')}</Typography.Text>
              </div>
              <MetricProgressBar
                percent={null}
                ariaLabel={t('overviewCard.diskAria', { server: server.display_name })}
              />
            </>
          ) : diskSummary.status === 'all_unavailable' ? (
            <>
              <div className="icps-overview-metric-main tabular-nums">
                <Typography.Text type="secondary">
                  {t('overviewCard.diskCapacityUnavailable')}
                </Typography.Text>
              </div>
              <MetricProgressBar
                percent={null}
                ariaLabel={t('overviewCard.diskAria', { server: server.display_name })}
              />
            </>
          ) : (
            <>
              <div className="icps-overview-metric-main tabular-nums">
                <Typography.Text type="secondary">{t('overviewCard.noSnapshot')}</Typography.Text>
              </div>
              <MetricProgressBar
                percent={null}
                ariaLabel={t('overviewCard.diskAria', { server: server.display_name })}
              />
            </>
          )}
        </div>
      </div>

      {/* Per-GPU Cards */}
      <section
        className={`icps-overview-section icps-overview-gpu-section${server.gpus.length === 0 ? ' is-empty' : ''}${!server.online ? ' is-offline' : ''}`}
        data-testid={`overview-gpus-${server.server_id}`}
        data-resource-kind="gpu"
        aria-label={t('overviewCard.gpuSectionAria', { server: server.display_name })}
      >
        <div className="icps-overview-section-head icps-overview-gpu-section-head">
          <span className="icps-overview-section-title icps-overview-gpu-section-title">
            <span
              className="icps-overview-gpu-badge"
              data-testid={`overview-gpu-badge-${server.server_id}`}
            >
              <ThunderboltOutlined aria-hidden="true" />
              <span>GPU</span>
            </span>
            {server.gpus.length > 0 ? (
              <span className="icps-overview-gpu-count tabular-nums">
                {t('units.gpuCount', { count: server.gpus.length })}
              </span>
            ) : null}
          </span>
        </div>

        {server.gpus.length > 0 ? (
          <div
            className={`icps-overview-gpu-grid${isSingleColGpu ? ' is-single-col' : ''}`}
            data-testid={`overview-gpu-grid-${server.server_id}`}
            data-gpu-columns={isSingleColGpu ? '1' : '2'}
          >
            {server.gpus.map((gpu) => (
              <GpuCard
                key={gpu.gpu_id}
                serverId={server.server_id}
                serverName={server.display_name}
                serverOnline={server.online}
                gpu={gpu}
                onNavigateResource={onNavigateResource}
              />
            ))}
          </div>
        ) : (
          <div className="icps-overview-empty-inline">{t('overviewCard.noGpusRegistered')}</div>
        )}
      </section>
    </article>
  );
}
