import { isLoopback } from './http-exposure.js';

export interface DeviceVendorArgs {
  readonly credentialFields: readonly string[];
  readonly defaultArgs?: Readonly<Record<string, unknown>>;
}

export interface DeviceArgsTarget {
  readonly name: string;
  readonly host: string;
  readonly credentialEnv?: Readonly<Record<string, string>>;
}

export interface DeviceToolSchema {
  readonly properties?: object;
  readonly required?: readonly string[];
}

export class DeviceCredentialsMissingError extends Error {
  readonly name = 'DeviceCredentialsMissingError';

  constructor(deviceName: string, readonly fields: readonly string[]) {
    super(`DEVICE_CREDENTIALS_REQUIRED: ${deviceName} — ${fields.join(', ')} 값이 없어 접속하지 않았습니다`);
  }
}

export function deviceBaseUrl(host: string): string {
  return /^https?:\/\//i.test(host) ? host.replace(/\/$/, '') : `https://${host}`;
}

export function isLoopbackTarget(target: string): boolean {
  return isLoopback(new URL(deviceBaseUrl(target)).hostname.replace(/^\[|\]$/g, ''));
}

const isBlank = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

// 인자 병합 우선순위: defaultArgs < device.host < credentialEnv 해석값 < 사용자입력.
export function mergeDeviceArgs(
  vendor: DeviceVendorArgs,
  device: DeviceArgsTarget,
  userArgs: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  const fromEnv: Record<string, unknown> = {};
  for (const [field, envName] of Object.entries(device.credentialEnv ?? {})) {
    const value = process.env[envName];
    if (value !== undefined) fromEnv[field] = value;
  }
  return { ...(vendor.defaultArgs ?? {}), host: device.host, ...fromEnv, ...userArgs };
}

/**
 * 등록 장비에 실행할 도구 인자를 확정한다. 도구가 `host`를 받지 않으면 제거하고,
 * OpenStack 계열 도구에는 같은 장비의 identityBaseUrl로 바꿔 전달한다.
 * 자격 증명이 비면 접속 자체를 거부한다. 'mock' 채움은 루프백 모의 장비에만 적용된다.
 */
export function resolveDeviceToolArgs(
  vendor: DeviceVendorArgs,
  device: DeviceArgsTarget,
  userArgs: Readonly<Record<string, unknown>>,
  schema: DeviceToolSchema | undefined,
): Record<string, unknown> {
  const args = mergeDeviceArgs(vendor, device, userArgs);
  const properties = schema?.properties;
  const accepts = (field: string): boolean => properties === undefined || Object.hasOwn(properties, field);
  if (!accepts('host')) {
    if (accepts('identityBaseUrl') && isBlank(args.identityBaseUrl)) {
      args.identityBaseUrl = `${deviceBaseUrl(String(args.host))}/openstack/identity/v2.0`;
    }
    delete args.host;
  }

  const missing = vendor.credentialFields.filter((field) => accepts(field) && isBlank(args[field]));
  if (missing.length === 0) return args;
  if (!isLoopbackTarget(String(args.identityBaseUrl ?? args.host ?? device.host))) {
    throw new DeviceCredentialsMissingError(device.name, missing);
  }
  for (const field of missing) {
    if (schema?.required?.includes(field)) args[field] = 'mock';
  }
  return args;
}
