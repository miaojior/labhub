import { useMemo } from 'react';
import { Radio } from 'antd';
import type { TimePreset } from '../api/types';
import { useI18n } from '../i18n';
import { QUICK_TIME_PRESETS, presetLabel } from '../utils/time';

interface TimePresetPickerProps {
  value: TimePreset | '';
  onChange: (preset: TimePreset) => void;
  size?: 'small' | 'middle';
}

export function TimePresetPicker({ value, onChange, size = 'middle' }: TimePresetPickerProps) {
  const { locale, t } = useI18n();
  const options = useMemo(
    () => QUICK_TIME_PRESETS.map((preset) => ({ value: preset, label: presetLabel(preset, locale) })),
    [locale],
  );

  return (
    <div role="radiogroup" aria-label={t('time.quickPresetsAria')}>
      <Radio.Group
        className="icps-time-presets"
        size={size}
        optionType="button"
        buttonStyle="solid"
        options={options}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}
