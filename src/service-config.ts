import { DeliveryError } from './errors.js';

export type ServiceMode = 'ordinary' | 'developer';
/** New box placements must supply both trusted values; legacy launches stay unlogged. */
export function boxUsageConfiguration({ mode, serviceMode, usageDirectory, developerMode }: {
  mode: string; serviceMode?: string | undefined; usageDirectory?: string | undefined; developerMode?: string | undefined;
}): { serviceMode: ServiceMode; usageDirectory: string } | undefined {
  if (serviceMode === undefined && usageDirectory === undefined) return undefined;
  if (mode !== 'box' || !['ordinary', 'developer'].includes(serviceMode ?? '') || !usageDirectory || developerMode !== undefined)
    throw new DeliveryError('INCOMPATIBLE_OPTIONS', 'Box usage logging requires --service-mode ordinary or developer and --usage-log-dir, without --developer-mode.');
  return { serviceMode: serviceMode as ServiceMode, usageDirectory };
}
export type BoxShape = 'legacy' | 'elements';
/** Only an explicit box launch selects the new element declarations. */
export function boxShapeConfiguration(value: string | undefined, mode: string): BoxShape {
  if (value !== undefined && (mode !== 'box' || !['legacy', 'elements'].includes(value)))
    throw new DeliveryError('INCOMPATIBLE_OPTIONS', 'Choose --box-shape legacy or elements only in box mode.');
  return value === 'elements' ? 'elements' : 'legacy';
}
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
