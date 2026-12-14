import { useEffect, useMemo, useRef } from 'react';
import * as echarts from 'echarts';
import { Spin } from 'antd';
import { useI18n } from '../i18n';
import { useTheme } from '../theme/themeContext';
import { EmptyState } from './StateFeedback';

export interface TrendChartProps {
  option: echarts.EChartsOption | null;
  loading?: boolean;
  height?: number;
  emptyTitle?: string;
  emptyDescription?: string;
  onPointClick?: (params: { name: string; seriesName?: string; dataIndex: number }) => void;
}

const LIGHT_SERIES_COLOR_MAP: Record<string, string> = {
  '#1d4ed8': '#1d5ef0',
  '#3451b2': '#1d5ef0',
  '#395ae3': '#1d5ef0',
  '#1677ff': '#1d5ef0',
  '#4f46e5': '#0284c7',
  '#6366f1': '#0284c7',
  '#0ea5e9': '#0284c7',
  '#7c3aed': '#0d9488',
  '#0d9488': '#059669',
  '#10b981': '#059669',
  '#16a34a': '#059669',
  '#d97706': '#d97706',
  '#b45309': '#b45309',
};

const DARK_SERIES_COLOR_MAP: Record<string, string> = {
  '#1d4ed8': '#60a5fa',
  '#1d5ef0': '#60a5fa',
  '#3451b2': '#60a5fa',
  '#395ae3': '#60a5fa',
  '#1677ff': '#60a5fa',
  '#0284c7': '#38bdf8',
  '#0ea5e9': '#38bdf8',
  '#059669': '#34d399',
  '#10b981': '#34d399',
  '#06b6d4': '#2dd4bf',
  '#4f46e5': '#38bdf8',
  '#0d9488': '#34d399',
  '#16a34a': '#34d399',
  '#6366f1': '#60a5fa',
  '#7c3aed': '#2dd4bf',
  '#d97706': '#fbbf24',
  '#b45309': '#fbbf24',
  '#f59e0b': '#fcd34d',
  '#64748b': '#94a3b8',
};

function applyThemeToAxis(axis: unknown, isDark: boolean): unknown {
  if (!axis) return axis;
  const labelColor = isDark ? '#9ab3d6' : '#43587a';
  const nameColor = isDark ? '#9ab3d6' : '#43587a';
  const lineColor = isDark ? '#243a5e' : '#d5e6fc';
  const splitColor = isDark ? '#1a2d4a' : '#ebf3fe';

  const patchOne = (item: Record<string, unknown>) => ({
    ...item,
    axisLabel: {
      ...(typeof item.axisLabel === 'object' && item.axisLabel !== null ? item.axisLabel : {}),
      color: labelColor,
    },
    nameTextStyle: {
      ...(typeof item.nameTextStyle === 'object' && item.nameTextStyle !== null
        ? item.nameTextStyle
        : {}),
      color: nameColor,
    },
    axisLine: {
      ...(typeof item.axisLine === 'object' && item.axisLine !== null ? item.axisLine : {}),
      lineStyle: { color: lineColor },
    },
    splitLine: {
      ...(typeof item.splitLine === 'object' && item.splitLine !== null ? item.splitLine : {}),
      lineStyle: { color: splitColor },
    },
  });

  if (Array.isArray(axis)) {
    return axis.map((a) =>
      typeof a === 'object' && a !== null ? patchOne(a as Record<string, unknown>) : a,
    );
  }
  if (typeof axis === 'object') {
    return patchOne(axis as Record<string, unknown>);
  }
  return axis;
}

function applyChartTheme(option: echarts.EChartsOption, isDark: boolean): echarts.EChartsOption {
  const textColor = isDark ? '#e8f1ff' : '#0f1f3d';
  const mutedColor = isDark ? '#9ab3d6' : '#43587a';
  const tooltipBg = isDark ? '#162540' : '#ffffff';
  const tooltipBorder = isDark ? '#2a4570' : '#cfe3fc';
  const seriesColorMap = isDark ? DARK_SERIES_COLOR_MAP : LIGHT_SERIES_COLOR_MAP;

  const nextTooltip =
    option.tooltip && !Array.isArray(option.tooltip)
      ? {
          ...option.tooltip,
          backgroundColor: tooltipBg,
          borderColor: tooltipBorder,
          textStyle: {
            color: textColor,
            fontSize: 12,
            ...(option.tooltip.textStyle ?? {}),
          },
        }
      : option.tooltip;

  const nextLegend =
    option.legend && !Array.isArray(option.legend)
      ? {
          ...option.legend,
          textStyle: {
            fontSize: 12,
            ...(option.legend.textStyle ?? {}),
            color: mutedColor,
          },
        }
      : option.legend;

  const nextSeries = Array.isArray(option.series)
    ? option.series.map((s) => {
        if (!s || typeof s !== 'object') return s;
        const record = s as Record<string, unknown>;
        const itemStyle = record.itemStyle as Record<string, unknown> | undefined;
        const rawColor = typeof itemStyle?.color === 'string' ? itemStyle.color.toLowerCase() : '';
        const mapped = rawColor ? seriesColorMap[rawColor] : undefined;
        if (!mapped || mapped === rawColor) return s;
        return {
          ...s,
          itemStyle: {
            ...itemStyle,
            color: mapped,
          },
        };
      })
    : option.series;

  return {
    ...option,
    backgroundColor: 'transparent',
    textStyle: {
      color: textColor,
      fontFamily:
        "'Punctuation SC', 'Inter', ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
      ...(option.textStyle ?? {}),
    },
    tooltip: nextTooltip,
    legend: nextLegend,
    xAxis: applyThemeToAxis(option.xAxis, isDark) as echarts.EChartsOption['xAxis'],
    yAxis: applyThemeToAxis(option.yAxis, isDark) as echarts.EChartsOption['yAxis'],
    series: nextSeries as echarts.EChartsOption['series'],
  };
}

/**
 * ECharts wrapper with ResizeObserver, VitePress light/dark theming, and click-to-zoom support.
 * Callers MUST pass `connectNulls: false` on time-series to avoid fabricating continuous lines over gaps.
 */
export function TrendChart({
  option,
  loading = false,
  height = 270,
  emptyTitle,
  emptyDescription,
  onPointClick,
}: TrendChartProps) {
  const { t } = useI18n();
  const { isDark } = useTheme();
  const resolvedEmptyTitle = emptyTitle ?? t('common.noChartData');
  const resolvedEmptyDescription = emptyDescription ?? t('common.noObservedRecords');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const clickHandlerRef = useRef(onPointClick);
  clickHandlerRef.current = onPointClick;

  const themedOption = useMemo(
    () => (option ? applyChartTheme(option, isDark) : null),
    [option, isDark],
  );
  const hasOption = themedOption !== null;

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !hasOption) {
      return;
    }

    const instance = echarts.init(el);
    chartRef.current = instance;

    instance.on('click', (params) => {
      if (clickHandlerRef.current && typeof params.name === 'string') {
        clickHandlerRef.current({
          name: params.name,
          seriesName: typeof params.seriesName === 'string' ? params.seriesName : undefined,
          dataIndex: typeof params.dataIndex === 'number' ? params.dataIndex : -1,
        });
      }
    });

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            instance.resize();
          })
        : null;
    resizeObserver?.observe(el);

    return () => {
      resizeObserver?.disconnect();
      instance.dispose();
      chartRef.current = null;
    };
  }, [hasOption]);

  useEffect(() => {
    if (chartRef.current && themedOption) {
      chartRef.current.setOption(themedOption, { notMerge: true });
    }
  }, [themedOption]);

  if (!themedOption && !loading) {
    return (
      <div
        style={{
          height,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <EmptyState title={resolvedEmptyTitle} description={resolvedEmptyDescription} />
      </div>
    );
  }

  return (
    <Spin spinning={loading}>
      <div
        ref={containerRef}
        className="icps-chart-box"
        style={{ height }}
        data-testid="trend-chart"
      />
    </Spin>
  );
}
