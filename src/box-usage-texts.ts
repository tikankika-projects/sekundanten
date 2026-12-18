/** Box usage-log choice replies. */
export const boxUsageTexts = {
  removed: {
    sv: 'Användningsloggen är avstängd. De sparade loggposterna har tagits bort.',
    en: 'Usage logging is off. The stored log entries have been removed.',
  },
  removalPending: {
    sv: 'Användningsloggen är avstängd, men borttagningen kunde inte bekräftas. Sekundanten försöker igen vid nästa anslutning eller anrop.',
    en: 'Usage logging is off, but removal could not be confirmed. Sekundanten will try again at the next connection or call.',
  },
  choicePending: {
    sv: 'Valet kunde inte bekräftas. Den här anslutningen loggar inget mer. Sekundanten försöker spara valet och ta bort loggposterna igen vid nästa anslutning eller anrop.',
    en: 'The choice could not be confirmed. This connection logs nothing more. Sekundanten will try again to save the choice and remove the log entries at the next connection or call.',
  },
  requestFailed: {
    sv: 'Det gick inte att bekräfta att begäran sparades. Den här anslutningen loggar inget mer. Be om att stoppa användningsloggen igen.',
    en: 'The request could not be confirmed as saved. This connection logs nothing more. Ask to stop the usage log again.',
  },
  ordinary: {
    sv: 'Användningsloggen kan inte slås på i den här anslutningen. Boxen är inställd på vanligt läge.',
    en: 'Usage logging cannot be turned on in this connection. The box is set to ordinary mode.',
  },
};
