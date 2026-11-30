import { resolve } from 'node:path';
import { canonical, withinPath } from './platform.js';
import { failTexts } from './errors.js';

export const diagnosticLocationRefusal = {
  sv: 'Diagnostikmappen måste ligga utanför Sekundantens paket och arbetsytans kända rötter, utan symboliska länkar. I din egen lokala AI-app: ta bort --log-dir och sökvägen som följer ur Sekundantens startinställning. Diagnostiken sparas då i logs under Sekundantens inställningsmapp. För shell, brygga och box krävs --log-dir med en privat mapp utanför paketet och arbetsytans rötter.',
  en: 'The diagnostics folder must be outside the Sekundanten package and known workspace roots, without symbolic links. For your own local AI client, remove --log-dir and the following folder path from its Sekundanten entry. Diagnostics then use logs under the state folder. Shell, bridge and box launches require --log-dir with a private folder outside the package and workspace roots.',
};

/** Launchers check all their visible roots; the service can check only its own known roots. */
export async function validateDiagnosticDirectory(directory: string, packageRoot: string, knownRoots: readonly string[]) {
  try {
    await canonical(directory, true);
    for (const root of new Set([resolve(packageRoot), ...knownRoots])) {
      await canonical(root, true);
      if (withinPath(root, directory)) throw Error();
    }
  } catch {
    failTexts('DIAGNOSTICS_LOCATION_INVALID', diagnosticLocationRefusal);
  }
}
