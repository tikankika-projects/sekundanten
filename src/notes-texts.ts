// pending owner approval: C43 rows from part 5 of the accepted box hand-off plan.
export const missingRecordedFolder = {
  sv: 'Din valda studiemapp kan inte hittas. Visa var mappen finns nu, eller välj att sätta upp en ny studiemapp. Inget skrivs innan du har sagt ja.',
  en: 'Your chosen study folder cannot be found. Show where it is now, or choose to set up a new study folder. Nothing is written until you have said yes.',
};

// Pending owner approval: local missing-folder and invalid-location replies.
export const missingRecordedFolderAt = {
  sv: 'Din valda studiemapp kan inte hittas: {location}. Visa var mappen finns nu, eller välj att sätta upp en ny studiemapp. Inget skrivs innan du har sagt ja.',
  en: 'Your chosen study folder cannot be found: {location}. Show where it is now, or choose to set up a new study folder. Nothing is written until you have said yes.',
};
export const studyFolderLocationInvalid = {
  sv: 'Den mappen kan inte användas som studiemapp. Välj en annan mapp, eller be om ett förslag på en ny studiemapp.',
  en: 'That folder cannot be used as a study folder. Choose another folder, or ask for a proposed new study folder.',
};

// Pending owner approval: the two box rows from part 4 of the hand-off plan.
export const boxDescriptionAddition = {
  sv: 'Här kan du också spara AI-uppdrag och memon. När du sparar ett uppdrag eller memo ändras inte filen det gäller.',
  en: 'You can also save AI requests and memos here. Saving a request or memo leaves the file it concerns unchanged.',
};
export const boxStorage = {
  sv: 'Studiemappen, AI-uppdragen och dina memon ligger i lådan, på servern där Sekundanten körs. Sparning skickar inget till en AI-klient. Sekundanten kan ändra ett uppdrags läge; andra studiefiler ändras inte här. Metodleveranser loggas som tidigare.',
  en: "The study folder, AI requests and your memos are kept in the box, on the server where Sekundanten runs. Saving sends nothing to an AI client. Sekundanten can change a request's state; other study files stay unchanged here. Method deliveries are logged as before.",
};
export const repointQuestion = {
  sv: 'Ansluta den här befintliga studiemappen: {location}? Bara den sparade hänvisningen till mappen ändras.',
  en: 'Connect this existing study folder: {location}? Sekundanten will remember this location. No files in the folder will change.',
};
export const repointAnswers = { sv: { yes: 'Ja, anslut', no: 'Nej' }, en: { yes: 'Yes, connect', no: 'No' } };
export const repointConfirmed = {
  sv: 'Hänvisningen till studiemappen är uppdaterad. Inga filer i mappen ändrades.',
  en: 'Sekundanten now uses this study folder. No files in the folder changed.',
};
export const missingObservedRoots = {
  sv: 'Sekundanten kan inte kontrollera studiemappen just nu. Loggning startar inte. Inga loggar skrevs.',
  en: 'Sekundanten cannot check the study folder at the moment. Logging does not start. No logs were written.',
};

// Pending owner approval: file-read wording for step 2 of the box hand-off plan.
export const fileRevisionUnavailable = {
  sv: 'Filens version kan inte kontrolleras inom läsgränsen.',
  en: "The file's revision cannot be checked within the read limit.",
};
export const partialFileRead = {
  sv: 'Du ser bara en del av filen.',
  en: 'Only part of the file is shown.',
};
export const filePropertyLabels = {
  name: { sv: 'Filnamn', en: 'File name' },
  type: { sv: 'Filtyp', en: 'File type' },
  size: { sv: 'Storlek', en: 'Size' },
};

// Pending owner approval: request rows from parts 4–5 of the box hand-off plan.
// Length admission counts UTF-16 code units; the limit sentence is the wording
// explicitly supplied for this implementation step.
export const requestLabels = {
  handOff: { sv: 'Ta med till AI-klienten', en: 'Take to the AI client' },
  text: { sv: 'Vad vill du ha hjälp med i AI-klienten?', en: 'What would you like help with in the AI client?' },
  singular: { sv: 'AI-uppdrag', en: 'AI request' },
  plural: { sv: 'AI-uppdrag', en: 'AI requests' },
  read: { sv: 'Läs AI-uppdrag', en: 'Read AI requests' },
  nextStep: { sv: 'Visa nästa steg', en: 'Show the next step' },
  drop: { sv: 'Släpp uppdraget', en: 'Drop the request' },
  done: { sv: 'Markera som klart', en: 'Mark as done' },
  checkSave: { sv: 'Kontrollera sparningen', en: 'Check the save' },
  openRow: { sv: 'Läs', en: 'Read' },
  more: { sv: 'Visa fler', en: 'Show more' },
  words: { sv: 'Text', en: 'Text' },
  target: { sv: 'Gäller', en: 'About' },
  saved: { sv: 'Sparat', en: 'Saved' },
  state: { sv: 'Läge', en: 'State' },
  open: { sv: 'Öppet', en: 'Open' },
  doneState: { sv: 'Klart', en: 'Done' },
  dropped: { sv: 'Släppt', en: 'Dropped' },
  component: { sv: 'Del', en: 'Part' },
};
export const requestNotices = {
  savedFile: {
    sv: 'AI-uppdraget är sparat i {folder}. Det innehåller dina ord och en hänvisning till filen med den version du såg. Filen har inte kopierats eller ändrats.',
    en: 'The AI request is saved in {folder}. It keeps your words and a reference to the file, with the version you saw. The file has not been copied or changed.',
  },
  savedWorkspace: {
    sv: 'AI-uppdraget är sparat i {folder}. Det gäller hela studiemappen. Studiemappens övriga filer har inte kopierats eller ändrats av uppdraget.',
    en: 'The AI request is saved in {folder}. It concerns the whole study folder. The request has not copied or changed other files in the study folder.',
  },
  nextSteps: {
    sv: 'Öppna AI-klienten. Gå till chatten eller projektet för den här studiemappen eller kursen, med Sekundanten ansluten till samma studiemapp. Be om nästa steg.',
    en: 'Open the AI client. Go to the chat or project for this study folder or course, with Sekundanten connected to the same study folder. Ask for the next step.',
  },
  replay: {
    sv: 'Det här är svaret på samma tidigare anrop. Ingen ny kopia har sparats.',
    en: 'This is the outcome of the same earlier request. No new copy has been saved.',
  },
  dropQuestion: {
    sv: 'Släppa det här AI-uppdraget? Texten finns kvar, men uppdraget visas inte längre bland öppna uppdrag.',
    en: 'Drop this AI request? Its words are kept, but it will no longer appear among open requests.',
  },
  keepOpen: { sv: 'Behåll öppet', en: 'Keep open' },
  dropped: {
    sv: 'AI-uppdraget är markerat som släppt. Texten finns kvar. Filen det gäller har inte ändrats.',
    en: 'The AI request is marked as dropped. Its words are kept. The file it concerns has not changed.',
  },
  done: {
    sv: 'AI-uppdraget är markerat som klart. Texten finns kvar. Markeringen ändrar inte filen det gäller.',
    en: 'The AI request is marked as done. Its words are kept. Marking it does not change the file it concerns.',
  },
  noOpen: {
    sv: 'Det finns inga öppna AI-uppdrag i den här studiemappen.',
    en: 'There are no open AI requests in this study folder.',
  },
  empty: {
    sv: 'Det finns inga sparade AI-uppdrag i den här studiemappen.',
    en: 'There are no saved AI requests in this study folder.',
  },
  ordering: {
    sv: 'Öppna AI-uppdrag visas med det äldsta först.',
    en: 'Open AI requests are shown oldest first.',
  },
  partialOrdering: {
    sv: 'AI-uppdragen visas med det äldsta först bland dem som kunde läsas. Listan är inte fullständig.',
    en: 'AI requests are shown oldest first among those read. The list is incomplete.',
  },
  partialFile: {
    sv: 'Du ser bara en del av filen. Uppdraget sparar vilken del du såg och filens version. Resten av filen kopieras inte.',
    en: "Only part of the file is shown. The request records which part you saw and the file's revision. The rest of the file is not copied.",
  },
  targetChanged: {
    sv: 'Filen har ändrats sedan uppdraget sparades. Uppdragets ord och hänvisning till den tidigare versionen finns kvar.',
    en: "The file has changed since the request was saved. The request's words and reference to the earlier revision are kept.",
  },
  targetMissing: {
    sv: 'Filen som uppdraget gäller kan inte hittas. Uppdragets ord finns kvar.',
    en: "The file this request concerns cannot be found. The request's words are kept.",
  },
};

// A caller may use a nothing-saved/changed sentence only for a proved effect:none.
export const requestRefusals = {
  invalid: {
    sv: 'AI-uppdraget kunde inte sparas med de här uppgifterna. Inget sparades.',
    en: 'The AI request could not be saved with these details. Nothing was saved.',
  },
  textLimit: { sv: 'Texten får vara högst 20 000 tecken.', en: 'The text may be at most 20,000 characters.' },
  workspaceChanged: {
    sv: 'Den anslutna studiemappen har ändrats. Inget sparades i det här anropet.',
    en: 'The connected study folder has changed. This call saved nothing.',
  },
  targetChanged: {
    sv: 'Filen har ändrats sedan du läste den. Läs den igen innan du sparar uppdraget. Inget sparades.',
    en: 'The file has changed since you read it. Read it again before saving the request. Nothing was saved.',
  },
  targetUnavailable: {
    sv: 'Filen kan inte kontrolleras nu. AI-uppdraget sparades inte.',
    en: 'The file cannot be checked now. The AI request was not saved.',
  },
  revisionUnavailable: {
    sv: 'Ett uppdrag kan inte sparas för den här filen eftersom dess version inte kan kontrolleras inom läsgränsen. Inget sparades.',
    en: 'A request cannot be saved for this file because its revision cannot be checked within the read limit. Nothing was saved.',
  },
  methodExcluded: {
    sv: 'Metodtexter kan läsas här, men AI-uppdrag om att ändra dem kan inte sparas här.',
    en: 'Method texts can be read here, but requests to change them cannot be saved here.',
  },
  folderUnavailable: {
    sv: 'AI-uppdraget kan inte sparas i mappen för AI-uppdrag. Inget sparades.',
    en: 'The AI request cannot be saved in the AI requests folder. Nothing was saved.',
  },
  writerUnavailable: {
    sv: 'Det går inte att spara just nu. Inget sparades i det här anropet. Behåll texten och försök igen.',
    en: 'Saving is unavailable at the moment. This call saved nothing. Keep the text and try again.',
  },
  capacity: {
    sv: 'Sekundantens utrymme för sparningsposter är fullt. Inget sparades i det här anropet. Behåll texten.',
    en: "Sekundanten's save-record capacity is full. This call saved nothing. Keep the text.",
  },
  conflict: {
    sv: 'Samma sparnings-id har redan använts med andra uppgifter. Inget ändrades.',
    en: 'The same save ID has already been used with different details. Nothing changed.',
  },
  unknown: {
    sv: 'Det går inte att avgöra om sparningen blev klar. Behåll texten och kontrollera samma sparnings-id innan du väljer att spara igen.',
    en: 'It is not possible to tell whether the save completed. Keep the text and check the same save ID before choosing to save again.',
  },
  retainedUnavailable: {
    sv: 'Den tidigare sparningen kan inte kontrolleras. Ingen ny kopia har skapats. Behåll texten och kontrollera filen innan du väljer att spara igen.',
    en: 'The earlier save cannot be verified. No new copy has been created. Keep the text and check the file before choosing to save again.',
  },
  stateChanged: {
    sv: 'AI-uppdraget har ändrats eller är inte längre öppet. Inget ändrades i det här anropet. Läs uppdraget igen.',
    en: 'The AI request has changed or is no longer open. This call changed nothing. Read the request again.',
  },
  missing: { sv: 'AI-uppdraget kan inte hittas. Inget ändrades.', en: 'The AI request cannot be found. Nothing changed.' },
  invalidDisposition: {
    sv: 'AI-uppdragets läge kunde inte ändras med de här uppgifterna. Inget ändrades.',
    en: "The AI request's state could not be changed with these details. Nothing changed.",
  },
  listingUnavailable: {
    sv: 'AI-uppdragen kan inte läsas just nu. Inga uppdrag har ändrats.',
    en: 'The AI requests cannot be read at the moment. No request has changed.',
  },
  partialList: {
    sv: 'Listan är inte fullständig: {unreadable} poster kunde inte läsas, {invalid} hade ett okänt eller skadat format och {oversized} var för stora.',
    en: 'The list is incomplete: {unreadable} entries could not be read, {invalid} had an unknown or damaged format and {oversized} were too large.',
  },
  readLimit: {
    sv: 'Läsgränsen nåddes efter {inspected} poster. Mer kan finnas; allt visas inte här.',
    en: 'The read limit was reached after {inspected} entries. More may exist; not everything is shown here.',
  },
  listChanged: {
    sv: 'Listan har ändrats sedan förra läsningen. Läs listan igen; inget ändrades av det här anropet.',
    en: 'The list has changed since the previous read. Read the list again; this call changed nothing.',
  },
};

// Pending owner approval: memo rows from parts 4–5 of the box hand-off plan.
// The supplied limit sentence describes admission in UTF-16 code units.
export const memoLabels = {
  plural: { sv: 'Memon', en: 'Memos' },
  singular: { sv: 'Memo', en: 'Memo' },
  read: { sv: 'Läs memon', en: 'Read memos' },
  save: { sv: 'Spara memo', en: 'Save memo' },
  text: { sv: 'Min anteckning', en: 'My note' },
};
export const memoNotices = {
  saved: { sv: 'Ditt memo är sparat i {path}.', en: 'Your memo is saved in {path}.' },
  replay: requestNotices.replay,
  empty: { sv: 'Det finns inga memon i den här studiemappen.', en: 'There are no memos in this study folder.' },
  ordering: { sv: 'Memon visas med det senast sparade först.', en: 'Memos are shown newest saved first.' },
  partialOrdering: {
    sv: 'Memon visas med det senast sparade först bland dem som kunde läsas. Listan är inte fullständig.',
    en: 'Memos are shown newest saved first among those read. The list is incomplete.',
  },
};
export const memoRefusals = {
  invalid: {
    sv: 'Memot kunde inte sparas med de här uppgifterna. Inget sparades.',
    en: 'The memo could not be saved with these details. Nothing was saved.',
  },
  textLimit: { sv: 'Texten får vara högst 8 000 tecken.', en: 'The text may be at most 8,000 characters.' },
  folderUnavailable: {
    sv: 'Memot kan inte sparas i mappen för memon. Inget sparades.',
    en: 'The memo cannot be saved in the memos folder. Nothing was saved.',
  },
  partial: {
    sv: 'Memots text finns sparad i {path}, men uppgifterna som hör till sparningen kunde inte bekräftas. Kontrollera samma sparnings-id innan du sparar igen.',
    en: "The memo's text is saved at {path}, but its supporting save record could not be confirmed. Check the same save ID before saving again.",
  },
  listingUnavailable: {
    sv: 'Dina memon kan inte läsas just nu. Inga memon har ändrats.',
    en: 'Your memos cannot be read at the moment. No memo has changed.',
  },
  partialList: {
    sv: 'Listan över memon är inte fullständig: {unreadable} kunde inte läsas, {invalid} hade ett okänt eller skadat format och {oversized} var för stora.',
    en: 'The memo list is incomplete: {unreadable} could not be read, {invalid} had an unknown or damaged format and {oversized} were too large.',
  },
  workspaceChanged: requestRefusals.workspaceChanged,
  writerUnavailable: requestRefusals.writerUnavailable,
  capacity: requestRefusals.capacity,
  conflict: requestRefusals.conflict,
  unknown: requestRefusals.unknown,
  retainedUnavailable: requestRefusals.retainedUnavailable,
  readLimit: requestRefusals.readLimit,
  listChanged: requestRefusals.listChanged,
};

/** Fixed fallbacks for notes outcomes; specific supplied explanations take precedence. */
export const notesRefusalTexts: Record<string, { sv: string; en: string }> = {
  METHOD_EXCLUDED: requestRefusals.methodExcluded,
  TARGET_UNAVAILABLE: requestRefusals.targetUnavailable,
  INVALID_REQUEST: requestRefusals.listingUnavailable,
  INVALID_MEMO: memoRefusals.listingUnavailable,
  FILE_TOO_LARGE: fileRevisionUnavailable,
  NOTE_TOO_LARGE: {
    sv: 'Anteckningen är för stor för att läsas här. Inget ändrades.',
    en: 'The note is too large to read here. Nothing changed.',
  },
  LIST_BYTE_LIMIT: {
    sv: 'Läsgränsen för listan nåddes. Mer kan finnas; allt visas inte här.',
    en: 'The list read limit was reached. More may exist; not everything is shown here.',
  },
  LIST_CHANGED: requestRefusals.listChanged,
  REVISION_CONFLICT: {
    sv: 'Den sparade versionen har ändrats. Läs den igen innan du försöker igen.',
    en: 'The saved revision has changed. Read it again before trying again.',
  },
  OPERATION_UNAVAILABLE: requestRefusals.retainedUnavailable,
  REQUEST_MISSING: requestRefusals.missing,
  REQUEST_CLOSED: requestRefusals.stateChanged,
};
