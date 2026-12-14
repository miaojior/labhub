import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Divider,
  Input,
  Radio,
  Select,
  Space,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  ReloadOutlined,
  UserOutlined,
  PlusOutlined,
  ClockCircleOutlined,
} from '@ant-design/icons';
import type { AddressScope, ServerRow, TimePreset, UserCandidateRow } from '../api/types';
import { type MessageKey, useI18n } from '../i18n';
import { formatUserIdentity, getUserCandidateKey } from '../utils/identity';
import type { SharedFilterState } from '../utils/queryState';
import {
  computePresetBeijingRange,
  formatBeijingDateTime,
  parseBeijingInputToRFC3339,
  validateCustomTimeRange,
} from '../utils/time';
import { TimePresetPicker } from './TimePresetPicker';

export interface GlobalFilterBarProps {
  filters: SharedFilterState;
  onChange: (updater: Partial<SharedFilterState>) => void;
  servers: ServerRow[];
  serverMap: Map<string, ServerRow>;
  serversLoading?: boolean;
  candidates?: UserCandidateRow[];
  candidatesLoading?: boolean;
  candidatesHasMore?: boolean;
  showUsers?: boolean;
  showTimeRange?: boolean;
  showScope?: boolean;
  nonNetworkUserHint?: boolean;
  extraFilters?: ReactNode;
  onRefresh?: () => void;
  loading?: boolean;
}

function formatInputFromRfc3339(rfc: string): string {
  if (!rfc) return '';
  return formatBeijingDateTime(rfc, false);
}

export function GlobalFilterBar({
  filters,
  onChange,
  servers,
  serverMap,
  serversLoading = false,
  candidates = [],
  candidatesLoading = false,
  candidatesHasMore = false,
  showUsers = true,
  showTimeRange = true,
  showScope = false,
  nonNetworkUserHint = false,
  extraFilters,
  onRefresh,
  loading = false,
}: GlobalFilterBarProps) {
  const { locale, t } = useI18n();
  const [manualUidInput, setManualUidInput] = useState('');
  const [exactUsernameInput, setExactUsernameInput] = useState(filters.username);
  const [hasIdentityWarning, setHasIdentityWarning] = useState(false);

  // Directly editable start/end drafts protected against late API responses or unrelated re-renders
  const initialRange = useMemo(() => {
    if (filters.timeMode === 'custom') {
      return {
        start: formatInputFromRfc3339(filters.start),
        end: formatInputFromRfc3339(filters.end),
      };
    }
    const presetRange = computePresetBeijingRange(filters.preset);
    return {
      start: formatInputFromRfc3339(presetRange.start),
      end: formatInputFromRfc3339(presetRange.end),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [startDraft, setStartDraft] = useState<string>(initialRange.start);
  const [endDraft, setEndDraft] = useState<string>(initialRange.end);
  const [timeValidationErrorKey, setTimeValidationErrorKey] = useState<MessageKey | null>(null);

  // Track the external time state key so we only sync drafts on genuine external changes
  // (e.g., preset click, URL navigation, chart click zoom), never on unrelated response updates.
  const externalTimeKey = `${filters.timeMode}|${filters.preset}|${filters.start}|${filters.end}`;
  const lastSyncedTimeKeyRef = useRef<string>(externalTimeKey);
  const isEditingTimeRef = useRef<boolean>(false);

  useEffect(() => {
    if (externalTimeKey === lastSyncedTimeKeyRef.current) {
      return;
    }
    lastSyncedTimeKeyRef.current = externalTimeKey;

    if (isEditingTimeRef.current) {
      return;
    }

    if (filters.timeMode === 'custom') {
      setStartDraft(formatInputFromRfc3339(filters.start));
      setEndDraft(formatInputFromRfc3339(filters.end));
      setTimeValidationErrorKey(null);
    } else {
      const range = computePresetBeijingRange(filters.preset);
      setStartDraft(formatInputFromRfc3339(range.start));
      setEndDraft(formatInputFromRfc3339(range.end));
      setTimeValidationErrorKey(null);
    }
  }, [externalTimeKey, filters.timeMode, filters.preset, filters.start, filters.end]);

  useEffect(() => {
    setExactUsernameInput(filters.username);
  }, [filters.username]);

  const handlePresetChange = (preset: TimePreset) => {
    isEditingTimeRef.current = false;
    const range = computePresetBeijingRange(preset);
    setStartDraft(formatInputFromRfc3339(range.start));
    setEndDraft(formatInputFromRfc3339(range.end));
    setTimeValidationErrorKey(null);
    const nextKey = `preset|${preset}||`;
    lastSyncedTimeKeyRef.current = nextKey;
    onChange({
      timeMode: 'preset',
      preset,
      start: '',
      end: '',
    });
  };

  const applyEditedTime = (nextStartRaw: string, nextEndRaw: string) => {
    const parsedStart = parseBeijingInputToRFC3339(nextStartRaw);
    const parsedEnd = parseBeijingInputToRFC3339(nextEndRaw);
    const check = validateCustomTimeRange(parsedStart, parsedEnd, locale);
    if (!check.valid || !parsedStart || !parsedEnd) {
      setTimeValidationErrorKey(check.errorKey ?? 'time.validation.invalidRange');
      return;
    }
    setTimeValidationErrorKey(null);
    const nextKey = `custom|${filters.preset}|${parsedStart}|${parsedEnd}`;
    lastSyncedTimeKeyRef.current = nextKey;
    onChange({
      timeMode: 'custom',
      start: parsedStart,
      end: parsedEnd,
    });
  };

  const handleStartDraftChange = (val: string) => {
    isEditingTimeRef.current = true;
    setStartDraft(val);
    applyEditedTime(val, endDraft);
  };

  const handleEndDraftChange = (val: string) => {
    isEditingTimeRef.current = true;
    setEndDraft(val);
    applyEditedTime(startDraft, val);
  };

  const handleTimeBlur = () => {
    isEditingTimeRef.current = false;
  };

  // Build deduplicated user options from /api/v1/users + any currently selected manual UIDs
  const userOptions = useMemo(() => {
    const map = new Map<
      string,
      {
        value: string;
        label: string;
        searchText: string;
        uid: number | null;
        username: string | null;
        defaultSelected: boolean;
      }
    >();

    for (const c of candidates) {
      const key = getUserCandidateKey(c);
      if (map.has(key)) continue;
      const label = formatUserIdentity(c, serverMap, locale);
      const searchText = [
        c.username ?? '',
        c.uid !== null && c.uid !== undefined ? String(c.uid) : '',
        label,
      ]
        .join(' ')
        .toLowerCase();
      map.set(key, {
        value: key,
        label,
        searchText,
        uid: typeof c.uid === 'number' ? c.uid : null,
        username: c.username ?? null,
        defaultSelected: Boolean(c.default_selected),
      });
    }

    for (const uid of filters.uids) {
      const key = `uid:${uid}`;
      if (!map.has(key)) {
        map.set(key, {
          value: key,
          label: `UID ${uid}`,
          searchText: `uid ${uid}`,
          uid,
          username: null,
          defaultSelected: uid === 0 || uid >= 1000,
        });
      }
    }

    if (filters.username.trim()) {
      const key = `name:${filters.username.trim()}`;
      if (!map.has(key)) {
        map.set(key, {
          value: key,
          label: t('filter.userExactTag', { name: filters.username.trim() }),
          searchText: filters.username.trim().toLowerCase(),
          uid: null,
          username: filters.username.trim(),
          defaultSelected: false,
        });
      }
    }

    return Array.from(map.values());
  }, [candidates, serverMap, filters.uids, filters.username, locale, t]);

  // Compute current Select values based on filters
  const selectedUserKeys = useMemo(() => {
    if (filters.username.trim()) {
      return [`name:${filters.username.trim()}`];
    }
    if (filters.userMode === 'selected') {
      return filters.uids.map((uid) => `uid:${uid}`);
    }
    return [];
  }, [filters.username, filters.userMode, filters.uids]);

  const handleUserSelectionChange = (keys: string[]) => {
    setHasIdentityWarning(false);
    if (keys.length === 0) {
      // Explicit clear -> user_mode=selected with empty uid list (never implicitly becomes all!)
      onChange({
        userMode: 'selected',
        uids: [],
        username: '',
      });
      return;
    }

    const uidValues: number[] = [];
    const nameValues: string[] = [];

    for (const k of keys) {
      if (k.startsWith('uid:')) {
        const parsed = Number(k.slice(4));
        if (Number.isSafeInteger(parsed)) {
          uidValues.push(parsed);
        }
      } else if (k.startsWith('name:')) {
        nameValues.push(k.slice(5));
      }
    }

    if (nameValues.length > 0 && (nameValues.length > 1 || uidValues.length > 0)) {
      setHasIdentityWarning(true);
      if (uidValues.length > 0) {
        onChange({
          userMode: 'selected',
          uids: Array.from(new Set(uidValues)),
          username: '',
        });
      } else {
        onChange({
          userMode: 'default',
          uids: [],
          username: nameValues[0],
        });
      }
      return;
    }

    if (nameValues.length === 1) {
      onChange({
        userMode: 'default',
        uids: [],
        username: nameValues[0],
      });
      return;
    }

    onChange({
      userMode: 'selected',
      uids: Array.from(new Set(uidValues)),
      username: '',
    });
  };

  const handleSelectDefaultUsers = () => {
    setHasIdentityWarning(false);
    onChange({
      userMode: 'default',
      uids: [],
      username: '',
    });
  };

  const handleSelectAllUsers = () => {
    setHasIdentityWarning(false);
    onChange({
      userMode: 'all',
      uids: [],
      username: '',
    });
  };

  const handleClearUsers = () => {
    setHasIdentityWarning(false);
    onChange({
      userMode: 'selected',
      uids: [],
      username: '',
    });
  };

  const handleAddManualUid = () => {
    const trimmed = manualUidInput.trim();
    if (!/^[0-9]+$/.test(trimmed)) return;
    const uid = Number(trimmed);
    if (!Number.isSafeInteger(uid) || uid < 0 || uid > 4294967295) return;
    setHasIdentityWarning(false);
    const nextUids = Array.from(new Set([...filters.uids, uid]));
    setManualUidInput('');
    onChange({
      userMode: 'selected',
      uids: nextUids,
      username: '',
    });
  };

  const handleApplyExactUsername = () => {
    const trimmed = exactUsernameInput.trim();
    setHasIdentityWarning(false);
    if (!trimmed) {
      onChange({ username: '' });
      return;
    }
    onChange({
      username: trimmed,
      userMode: 'default',
      uids: [],
    });
  };

  const userModeBadge = useMemo(() => {
    if (filters.username.trim()) {
      return {
        text: t('filter.userBadge.exactName', { name: filters.username.trim() }),
        color: 'purple',
      };
    }
    if (filters.userMode === 'default') {
      return { text: t('filter.userBadge.default'), color: 'blue' };
    }
    if (filters.userMode === 'all') {
      return { text: t('filter.userBadge.all'), color: 'green' };
    }
    if (filters.uids.length === 0) {
      return { text: t('filter.userBadge.cleared'), color: 'orange' };
    }
    return {
      text: t('units.selectedUidsCount', { count: filters.uids.length }),
      color: 'geekblue',
    };
  }, [filters.username, filters.userMode, filters.uids.length, t]);

  const timeValidationError = timeValidationErrorKey ? t(timeValidationErrorKey) : null;

  return (
    <div className="icps-filter-layout" data-testid="global-filter-bar">
      <div className={showTimeRange ? 'icps-filter-panels has-time' : 'icps-filter-panels'}>
        <div className="icps-panel" role="group" aria-label={t('filter.resourceGroupAria')}>
          <div className="icps-filter-grid">
            {/* Server Selector */}
            <div className="icps-filter-field" style={{ minWidth: 210, maxWidth: 320, flex: '1 1 210px' }}>
              <span className="icps-filter-label">
                {t('filter.server')}
              </span>
              <Select
                mode="multiple"
                allowClear
                showSearch
                maxTagCount="responsive"
                loading={serversLoading}
                placeholder={t('filter.serverPlaceholder')}
                aria-label={t('filter.serverAria')}
                value={filters.servers}
                onChange={(values) => onChange({ servers: values })}
                filterOption={(input, option) => {
                  const target = String(option?.['data-search'] ?? '').toLowerCase();
                  return target.includes(input.trim().toLowerCase());
                }}
                options={servers.map((s) => ({
                  value: s.id,
                  'data-search': `${s.display_name} ${s.id} ${s.uuid}`,
                  label: (
                    <Space size={6}>
                      <span
                        className={`icps-dot ${s.online ? 'icps-dot-online' : 'icps-dot-offline'}`}
                      />
                      <span>{s.display_name}</span>
                      <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                        {s.online ? t('common.online') : t('common.offline')}
                      </Typography.Text>
                    </Space>
                  ),
                }))}
              />
            </div>

            {/* User Selector */}
            {showUsers ? (
              <div className="icps-filter-field" style={{ minWidth: 260, maxWidth: 420, flex: '1.3 1 280px' }}>
                <span className="icps-filter-label">
                  <span>{t('filter.user')}</span>
                  <Tag
                    color={userModeBadge.color}
                    style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px', paddingInline: 5 }}
                    data-testid="user-mode-tag"
                  >
                    {userModeBadge.text}
                  </Tag>
                  <Space size={4} style={{ marginLeft: 'auto' }}>
                    <Button
                      size="small"
                      type={
                        !filters.username && filters.userMode === 'default' ? 'primary' : 'default'
                      }
                      style={{ fontSize: 11, height: 20, padding: '0 6px' }}
                      onClick={handleSelectDefaultUsers}
                    >
                      {t('filter.userDefault')}
                    </Button>
                    <Button
                      size="small"
                      type={!filters.username && filters.userMode === 'all' ? 'primary' : 'default'}
                      style={{ fontSize: 11, height: 20, padding: '0 6px' }}
                      onClick={handleSelectAllUsers}
                    >
                      {t('filter.userAll')}
                    </Button>
                    <Button
                      size="small"
                      danger={
                        !filters.username &&
                        filters.userMode === 'selected' &&
                        filters.uids.length === 0
                      }
                      style={{ fontSize: 11, height: 20, padding: '0 6px' }}
                      onClick={handleClearUsers}
                    >
                      {t('filter.userClear')}
                    </Button>
                  </Space>
                </span>

                <Select
                  mode="multiple"
                  showSearch
                  allowClear
                  maxTagCount="responsive"
                  loading={candidatesLoading}
                  aria-label={t('filter.userAria')}
                  placeholder={
                    filters.username
                      ? t('filter.userPlaceholder.exactName', { name: filters.username })
                      : filters.userMode === 'default'
                        ? t('filter.userPlaceholder.default')
                        : filters.userMode === 'all'
                          ? t('filter.userPlaceholder.all')
                          : t('filter.userPlaceholder.cleared')
                  }
                  value={selectedUserKeys}
                  onChange={handleUserSelectionChange}
                  onClear={handleClearUsers}
                  filterOption={(input, option) => {
                    const target = String(option?.['data-search'] ?? '');
                    return target.includes(input.trim().toLowerCase());
                  }}
                  options={userOptions.map((opt) => ({
                    value: opt.value,
                    label: opt.label,
                    'data-search': opt.searchText,
                  }))}
                  popupRender={(menu) => (
                    <div>
                      {menu}
                      <Divider style={{ margin: '6px 0' }} />
                      <div style={{ padding: '4px 8px 6px' }}>
                        <Typography.Text
                          type="secondary"
                          style={{ display: 'block', fontSize: 11, marginBottom: 6 }}
                        >
                          {t('filter.userCandidatesBase')}
                          {candidatesHasMore ? t('filter.userCandidatesTruncated') : ''}
                          {nonNetworkUserHint
                            ? t('filter.userCandidatesNonNetworkSuffix')
                            : t('filter.userCandidatesDefaultSuffix')}
                        </Typography.Text>
                        <Space.Compact style={{ width: '100%', marginBottom: 6 }}>
                          <Input
                            size="small"
                            placeholder={t('filter.manualUidPlaceholder')}
                            value={manualUidInput}
                            onChange={(e) => setManualUidInput(e.target.value)}
                            onPressEnter={handleAddManualUid}
                          />
                          <Button size="small" icon={<PlusOutlined />} onClick={handleAddManualUid}>
                            {t('filter.addUid')}
                          </Button>
                        </Space.Compact>
                        <Space.Compact style={{ width: '100%' }}>
                          <Input
                            size="small"
                            prefix={<UserOutlined className="icps-search-icon" />}
                            placeholder={t('filter.exactUsernamePlaceholder')}
                            value={exactUsernameInput}
                            onChange={(e) => setExactUsernameInput(e.target.value)}
                            onPressEnter={handleApplyExactUsername}
                          />
                          <Button size="small" onClick={handleApplyExactUsername}>
                            {t('filter.queryByUsername')}
                          </Button>
                        </Space.Compact>
                      </div>
                    </div>
                  )}
                />
              </div>
            ) : null}

            {/* Network Address Scope */}
            {showScope ? (
              <div className="icps-filter-field" style={{ minWidth: 230 }}>
                <span className="icps-filter-label">{t('filter.scopeLabel')}</span>
                <Radio.Group
                  size="middle"
                  optionType="button"
                  buttonStyle="solid"
                  value={filters.scope}
                  onChange={(e) => onChange({ scope: e.target.value as AddressScope })}
                >
                  <Radio.Button value="public">{t('filter.scope.public')}</Radio.Button>
                  <Radio.Button value="reserved">{t('filter.scope.reserved')}</Radio.Button>
                  <Radio.Button value="all">{t('filter.scope.all')}</Radio.Button>
                </Radio.Group>
              </div>
            ) : null}

            {/* Module-specific filters */}
            {extraFilters}

            {/* Manual Refresh */}
            {onRefresh ? (
              <div
                className="icps-filter-field"
                style={{ minWidth: 'auto', marginInlineStart: 'auto' }}
              >
                <span className="icps-filter-label" style={{ visibility: 'hidden' }}>
                  {t('common.actions')}
                </span>
                <Button icon={<ReloadOutlined />} loading={loading} onClick={onRefresh}>
                  {t('common.refresh')}
                </Button>
              </div>
            ) : null}
          </div>

          {hasIdentityWarning ? (
            <Alert
              type="info"
              showIcon
              closable
              onClose={() => setHasIdentityWarning(false)}
              style={{ marginTop: 8 }}
              message={t('filter.userIdentityWarning')}
            />
          ) : null}

        </div>

        {showTimeRange ? (
          <div className="icps-panel icps-filter-time" role="group" aria-label={t('filter.timeGroupAria')}>
            <span className="icps-filter-label">
              <ClockCircleOutlined style={{ fontSize: 12 }} />
              <span>{t('filter.timeRangeLabel')}</span>
              {filters.timeMode === 'custom' ? (
                <Tag color="cyan" style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px' }}>
                  {t('common.custom')}
                </Tag>
              ) : null}
            </span>
            <TimePresetPicker
              value={filters.timeMode === 'preset' ? filters.preset : ''}
              onChange={handlePresetChange}
            />
            <div className="icps-time-inputs">
              <Tooltip title={t('filter.startTimeTooltip')}>
                <input
                  type="text"
                  className={`icps-datetime-input${timeValidationError ? ' is-invalid' : ''}`}
                  aria-label={t('filter.startTimeAria')}
                  placeholder={
                    filters.preset === 'all' && filters.timeMode === 'preset'
                      ? t('filter.allRetentionStart')
                      : 'YYYY-MM-DD HH:mm'
                  }
                  value={startDraft}
                  onChange={(e) => handleStartDraftChange(e.target.value)}
                  onBlur={handleTimeBlur}
                />
              </Tooltip>
              <span className="icps-time-separator">{t('filter.timeSeparator')}</span>
              <Tooltip title={t('filter.endTimeTooltip')}>
                <input
                  type="text"
                  className={`icps-datetime-input${timeValidationError ? ' is-invalid' : ''}`}
                  aria-label={t('filter.endTimeAria')}
                  placeholder={
                    filters.preset === 'all' && filters.timeMode === 'preset'
                      ? t('filter.allRetentionEnd')
                      : 'YYYY-MM-DD HH:mm'
                  }
                  value={endDraft}
                  onChange={(e) => handleEndDraftChange(e.target.value)}
                  onBlur={handleTimeBlur}
                />
              </Tooltip>
            </div>

            {timeValidationError ? (
              <Alert
                type="warning"
                showIcon
                banner
                style={{ borderRadius: 6 }}
                message={timeValidationError}
              />
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
