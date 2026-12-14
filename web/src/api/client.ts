import type {
  ApiErrorBody,
  CPUHostRow,
  CPUUserRow,
  DiskCurrentRow,
  GPUDeviceRow,
  GPUHostRow,
  GPUUserRow,
  HealthResponse,
  ListCPUHostsParams,
  ListCPUUsersParams,
  ListDiskCurrentParams,
  ListGPUDevicesParams,
  ListGPUHostsParams,
  ListGPUUsersParams,
  ListMemoryHostsParams,
  ListMemoryUsersParams,
  ListNetworkParams,
  ListNotificationsParams,
  ListUsersParams,
  MemoryHostRow,
  MemoryUserRow,
  NetworkRow,
  NotificationRow,
  OverviewResponse,
  PageResponse,
  PaginationParams,
  ServerRow,
  UserCandidateRow,
} from './types';

export class ApiError extends Error {
  readonly status: number;
  readonly path: string;
  readonly serverMessage?: string;

  constructor(message: string, status: number, path: string, serverMessage?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.path = path;
    this.serverMessage = serverMessage;
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

export function buildQueryString(params: object): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
    if (value === undefined || value === null || (value === '' && key !== 'gpu_model')) {
      continue;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined && item !== null && item !== '') {
          search.append(key, String(item));
        }
      }
      continue;
    }
    search.set(key, String(value));
  }
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}

/**
 * Always uses same-origin relative URLs.
 * Local development routes /api, /healthz, and /openapi.yaml through Vite's proxy.
 */
async function requestJson<T>(
  path: string,
  params?: object,
  signal?: AbortSignal,
): Promise<T> {
  const url = `${path}${params ? buildQueryString(params) : ''}`;
  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
    },
    signal,
  });

  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    let serverMessage: string | undefined;
    try {
      const body = (await response.json()) as Partial<ApiErrorBody>;
      if (body && typeof body.error === 'string' && body.error.trim().length > 0) {
        serverMessage = body.error.trim();
        message = serverMessage;
      }
    } catch {
      // Fall back to status message when body is not JSON
    }
    throw new ApiError(message, response.status, url, serverMessage);
  }

  return (await response.json()) as T;
}

export const apiClient = {
  health(signal?: AbortSignal): Promise<HealthResponse> {
    return requestJson<HealthResponse>('/healthz', undefined, signal);
  },

  listServers(params?: PaginationParams, signal?: AbortSignal): Promise<PageResponse<ServerRow>> {
    return requestJson<PageResponse<ServerRow>>('/api/v1/servers', params, signal);
  },

  getOverview(signal?: AbortSignal): Promise<OverviewResponse> {
    return requestJson<OverviewResponse>('/api/v1/overview', undefined, signal);
  },

  listUsers(params?: ListUsersParams, signal?: AbortSignal): Promise<PageResponse<UserCandidateRow>> {
    return requestJson<PageResponse<UserCandidateRow>>('/api/v1/users', params, signal);
  },

  listNetwork(params?: ListNetworkParams, signal?: AbortSignal): Promise<PageResponse<NetworkRow>> {
    return requestJson<PageResponse<NetworkRow>>('/api/v1/network', params, signal);
  },

  listGPUUsers(params?: ListGPUUsersParams, signal?: AbortSignal): Promise<PageResponse<GPUUserRow>> {
    return requestJson<PageResponse<GPUUserRow>>('/api/v1/gpu/users', params, signal);
  },

  listGPUDevices(
    params?: ListGPUDevicesParams,
    signal?: AbortSignal,
  ): Promise<PageResponse<GPUDeviceRow>> {
    return requestJson<PageResponse<GPUDeviceRow>>('/api/v1/gpu/devices', params, signal);
  },

  listGPUHosts(params?: ListGPUHostsParams, signal?: AbortSignal): Promise<PageResponse<GPUHostRow>> {
    return requestJson<PageResponse<GPUHostRow>>('/api/v1/gpu/hosts', params, signal);
  },

  listCPUUsers(params?: ListCPUUsersParams, signal?: AbortSignal): Promise<PageResponse<CPUUserRow>> {
    return requestJson<PageResponse<CPUUserRow>>('/api/v1/cpu/users', params, signal);
  },

  listCPUHosts(params?: ListCPUHostsParams, signal?: AbortSignal): Promise<PageResponse<CPUHostRow>> {
    return requestJson<PageResponse<CPUHostRow>>('/api/v1/cpu/hosts', params, signal);
  },

  listMemoryUsers(
    params?: ListMemoryUsersParams,
    signal?: AbortSignal,
  ): Promise<PageResponse<MemoryUserRow>> {
    return requestJson<PageResponse<MemoryUserRow>>('/api/v1/memory/users', params, signal);
  },

  listMemoryHosts(
    params?: ListMemoryHostsParams,
    signal?: AbortSignal,
  ): Promise<PageResponse<MemoryHostRow>> {
    return requestJson<PageResponse<MemoryHostRow>>('/api/v1/memory/hosts', params, signal);
  },

  listDiskCurrent(
    params?: ListDiskCurrentParams,
    signal?: AbortSignal,
  ): Promise<PageResponse<DiskCurrentRow>> {
    return requestJson<PageResponse<DiskCurrentRow>>('/api/v1/disk/current', params, signal);
  },

  listNotifications(
    params?: ListNotificationsParams,
    signal?: AbortSignal,
  ): Promise<PageResponse<NotificationRow>> {
    return requestJson<PageResponse<NotificationRow>>('/api/v1/notifications', params, signal);
  },

};
