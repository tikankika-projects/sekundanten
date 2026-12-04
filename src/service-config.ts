import { DeliveryError } from './errors.js';

export type ServiceMode = 'ordinary' | 'developer';
/** A strict install choice, independent of serving mode, route and authority. */
export function serviceConfiguration(value?: string): { serviceMode: ServiceMode } {
  if (value !== undefined && value !== 'true' && value !== 'false')
    throw new DeliveryError('INVALID_DEVELOPER_MODE', 'Choose --developer-mode true or false.');
  return { serviceMode: value === 'true' ? 'developer' : 'ordinary' };
}

/** Read-only authority comes from an explicit launch choice, never client metadata. */
export function readOnlyConfiguration(value?: string): boolean {
  if (value !== undefined && value !== 'true' && value !== 'false')
    throw new DeliveryError('INCOMPATIBLE_OPTIONS', 'Choose --read-only true or false.');
  return value === 'true';
}
