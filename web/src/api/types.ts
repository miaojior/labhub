/**
 * Exact TypeScript contract derived from panel/openapi.yaml (OpenAPI 3.1.0).
 * Do not fabricate fields or endpoints not present in the contract.
 */

export type TimePreset = 'today' | '7d' | '30d' | '90d' | 'all' | '24h';
export type UserMode = 'default' | 'all' | 'selected';
export type AddressScope = 'public' | 'reserved' | 'all';
export type GroupBy = 'total' | 'hour' | 'trend';
export type TrendGranularity = 'hour' | '6h' | 'day' | 'week' | 'month' | 'year';

export interface TrendBucket {
  bucket_start?: string;
  bucket_end?: string;
  granularity?: TrendGranularity;
}

export type CoverageSource = 'detail' | 'hourly' | 'unavailable';

export interface CoverageSegment {
  start: string;
  end: string;
  source: CoverageSource;
}

export interface PageResponse<T> {
  rows: T[];
  coverage?: CoverageSegment[];
  next_offset?: number;
}

export interface ApiErrorBody {
  error: string;
}

export interface HealthResponse {
  status: 'ok';
}

export interface ServerRow {
  id: string;
  uuid: string;
  display_name: string;
  last_seen: string;
  online: boolean;
}

export interface OverviewCPU {
  window_start: string;
  window_end: string;
  observed_seconds: number;
  utilization_percent: number | null;
}

export interface OverviewMemory {
  sampled_at: string;
  used_bytes: string | null;
  total_bytes: string | null;
  used_percent: number | null;
}

export interface OverviewFilesystem {
  mountpoint: string;
  source: string | null;
  filesystem_type: string;
  sampled_at: string;
  used_bytes: string | null;
  total_bytes: string | null;
  available_bytes: string | null;
  used_percent: number | null;
}

export interface OverviewGPU {
  gpu_id: string;
  uuid: string;
  index: number | null;
  name: string;
  window_start: string | null;
  window_end: string | null;
  sampled_at: string | null;
  memory_sampled_at: string | null;
  observed_seconds: number;
  memory_used_bytes: string | null;
  memory_total_bytes: string | null;
  memory_used_percent: number | null;
  gpu_core_utilization_percent: number | null;
  gpu_bandwidth_utilization_percent: number | null;
  occupants?: {
    complete: boolean;
    users: {
      uid: number;
      username: string | null;
      memory_used_bytes: string | null;
    }[];
  } | null;
}

export interface OverviewServer {
  server_id: string;
  display_name: string;
  online: boolean;
  last_seen: string;
  cpu: OverviewCPU | null;
  memory: OverviewMemory | null;
  filesystems_sampled_at: string | null;
  filesystems: OverviewFilesystem[];
  gpus: OverviewGPU[];
}

export interface OverviewResponse {
  rows: OverviewServer[];
}

export interface UserCandidateRow {
  server_id?: string | null;
  uid?: number | null;
  username?: string | null;
  default_selected?: boolean;
}

export interface NetworkRow extends TrendBucket {
  server_id?: string | null;
  uid?: number | null;
  username?: string | null;
  hour?: string;
  ipv4_down_bytes: string;
  ipv4_up_bytes: string;
  ipv6_down_bytes: string;
  ipv6_up_bytes: string;
  unknown_down_bytes?: string;
  unknown_up_bytes?: string;
}

export interface GPUUserRow extends TrendBucket {
  server_id?: string | null;
  uid?: number | null;
  username?: string | null;
  hour?: string;
  occupied_card_hours: number;
  memory_card_hours: number;
  core_card_hours?: number | null;
  bandwidth_card_hours?: number | null;
  combined_card_hours?: number | null;
}

export interface GPUDeviceRow extends TrendBucket {
  server_id: string;
  hour?: string;
  gpu_id: string;
  uuid: string;
  name: string;
  memory_total_bytes?: string | null;
  observed_card_hours: number;
  occupied_card_hours?: number | null;
  idle_card_hours?: number | null;
  occupancy_percent?: number | null;
  idle_percent?: number | null;
  gpu_utilization_percent?: number | null;
  memory_utilization_percent?: number | null;
  encoder_utilization_percent?: number | null;
  decoder_utilization_percent?: number | null;
  average_memory_used_bytes?: number | null;
  memory_used_observed_card_hours?: number | null;
  peak_memory_used_bytes?: string | null;
}

export interface GPUHostRow extends TrendBucket {
  server_id?: string;
  hour?: string;
  observed_card_hours: number;
  occupied_card_hours?: number | null;
  idle_card_hours?: number | null;
  occupancy_percent?: number | null;
  idle_percent?: number | null;
  gpu_utilization_percent?: number | null;
  memory_utilization_percent?: number | null;
  encoder_utilization_percent?: number | null;
  decoder_utilization_percent?: number | null;
  average_memory_used_bytes?: number | null;
  memory_used_percent?: number | null;
  peak_memory_used_bytes?: string | null;
}

export interface CPUUserRow extends TrendBucket {
  server_id?: string | null;
  uid?: number | null;
  username?: string | null;
  hour?: string;
  core_hours: number;
  user_ns: string;
  system_ns: string;
}

export interface CPUHostRow extends TrendBucket {
  server_id?: string;
  hour?: string;
  observed_seconds: number;
  utilization_percent?: number | null;
  idle_percent?: number | null;
  iowait_percent?: number | null;
}

export interface MemoryUserRow extends TrendBucket {
  server_id?: string | null;
  uid?: number | null;
  username?: string | null;
  hour?: string;
  gib_hours?: number | null;
  swap_gib_hours?: number | null;
  peak_pss_bytes?: string | null;
  peak_swap_pss_bytes?: string | null;
}

export interface MemoryHostRow extends TrendBucket {
  server_id?: string;
  hour?: string;
  observed_seconds?: number | null;
  average_total_bytes?: number | null;
  average_used_bytes?: number | null;
  peak_used_bytes?: string | null;
  average_swap_total_bytes?: number | null;
  average_swap_used_bytes?: number | null;
  peak_swap_used_bytes?: string | null;
}

export interface DiskCurrentRow {
  server_id?: string | null;
  uid?: number | null;
  username?: string | null;
  timestamp: string;
  home_path: string;
  used_bytes: string;
}

export type NotificationSource = 'agent' | 'panel' | (string & {});
export type NotificationSeverity = 'warning' | 'error' | (string & {});

export interface NotificationRow {
  id: string;
  source: NotificationSource;
  server_id: string | null;
  display_name: string | null;
  component: string;
  code: string;
  severity: NotificationSeverity;
  first_at: string;
  last_at: string;
}

export interface TimeQueryParams {
  preset?: TimePreset;
  start?: string;
  end?: string;
}

export interface UserFilterQueryParams {
  user_mode?: UserMode;
  uid?: number[];
  username?: string;
}

export interface PaginationParams {
  limit?: number;
  offset?: number;
}

export interface ListUsersParams extends TimeQueryParams, PaginationParams {
  server_id?: string[];
}

export interface ListNetworkParams extends TimeQueryParams, UserFilterQueryParams, PaginationParams {
  server_id?: string[];
  scope?: AddressScope;
  group_by?: GroupBy;
}

export interface ListGPUUsersParams
  extends TimeQueryParams,
    UserFilterQueryParams,
    PaginationParams {
  server_id?: string[];
  gpu_id?: string;
  gpu_model?: string;
  group_by?: GroupBy;
}

export interface ListGPUDevicesParams extends TimeQueryParams, PaginationParams {
  server_id?: string[];
  gpu_id?: string;
  group_by?: GroupBy;
}

export interface ListGPUHostsParams extends TimeQueryParams, PaginationParams {
  server_id?: string[];
  gpu_id?: string;
  group_by?: GroupBy;
}

export interface ListCPUUsersParams
  extends TimeQueryParams,
    UserFilterQueryParams,
    PaginationParams {
  server_id?: string[];
  group_by?: GroupBy;
}

export interface ListCPUHostsParams extends TimeQueryParams, PaginationParams {
  server_id?: string[];
  group_by?: GroupBy;
}

export interface ListMemoryUsersParams
  extends TimeQueryParams,
    UserFilterQueryParams,
    PaginationParams {
  server_id?: string[];
  group_by?: GroupBy;
}

export interface ListMemoryHostsParams extends TimeQueryParams, PaginationParams {
  server_id?: string[];
  group_by?: GroupBy;
}

export interface ListDiskCurrentParams extends UserFilterQueryParams, PaginationParams {
  server_id?: string[];
}

export interface ListNotificationsParams extends PaginationParams {
  server_id?: string[];
}
